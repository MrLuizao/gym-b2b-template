import { FieldValue } from 'firebase-admin/firestore';

import { db } from './db';

const MAX_AHEAD_DAYS = 8;

function todayCdmx(): { date: string; minutes: number } {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface BookClassResult {
  ok: true;
  already?: boolean;
  bookingId: string;
  booked?: number;
  date: string;
  branchId: string;
  className: string;
}

/// Reserva una clase por ocurrencia (fecha CDMX) validando membresía, alcance
/// de sede, vigencia horaria, idempotencia y cupo transaccional.
export async function bookClassForMember(opts: {
  uidOrMemberId: string;
  classId: string;
  date?: string;
  branchId?: string;
}): Promise<BookClassResult> {
  const { date: today, minutes: nowMinutes } = todayCdmx();
  const date =
    typeof opts.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)
      ? opts.date
      : today;

  if (date < today || date > addDays(today, MAX_AHEAD_DAYS)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Fecha de reserva fuera de rango (máximo 8 días de anticipación)',
    });
  }

  const classRef = db().collection('classes').doc(opts.classId);
  const classSnap = await classRef.get();
  if (!classSnap.exists) {
    throw createError({ statusCode: 404, statusMessage: 'Clase no encontrada' });
  }
  const gymClass = classSnap.data() ?? {};
  const className = String(gymClass.name ?? opts.classId);
  const branchIds = (gymClass.branch_ids as string[]) ?? [];

  const requestedBranchId =
    typeof opts.branchId === 'string' && branchIds.includes(opts.branchId)
      ? opts.branchId
      : null;

  let memberSnap = await db().collection('users').doc(opts.uidOrMemberId).get();
  if (!memberSnap.exists) {
    const q = await db()
      .collection('users')
      .where('auth_uid', '==', opts.uidOrMemberId)
      .limit(1)
      .get();
    memberSnap = q.empty ? memberSnap : q.docs[0]!;
  }
  if (!memberSnap.exists) {
    throw createError({ statusCode: 404, statusMessage: 'Socio no encontrado' });
  }

  const member = memberSnap.data() ?? {};
  const authUid = String(member.auth_uid ?? memberSnap.id);

  if (member.membership_status !== 'ACTIVE') {
    throw createError({
      statusCode: 403,
      statusMessage: 'Membresía vencida — pasa a caja para renovar',
    });
  }

  const bookingBranch =
    requestedBranchId ??
    (branchIds.includes(member.branch_id) ? String(member.branch_id) : null) ??
    branchIds[0] ??
    '';

  const planSnap = member.membership_plan_id
    ? await db().collection('plans').doc(String(member.membership_plan_id)).get()
    : null;
  if (
    planSnap?.data()?.all_branches !== true &&
    bookingBranch !== member.branch_id
  ) {
    throw createError({
      statusCode: 403,
      statusMessage: 'Tu plan no incluye esta sede — solo tu sede de registro',
    });
  }

  const branchTime =
    (gymClass.branch_times as Record<string, { start_minutes?: number; end_minutes?: number }>)?.[
      bookingBranch
    ] ?? null;
  const endMinutes = Number(branchTime?.end_minutes ?? gymClass.end_minutes ?? 0);
  if (date === today && endMinutes > 0 && nowMinutes >= endMinutes) {
    throw createError({
      statusCode: 409,
      statusMessage: 'La clase de hoy ya terminó',
    });
  }

  const dateFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const existing = await db()
    .collection('bookings')
    .where('class_id', '==', opts.classId)
    .where('auth_uid', '==', authUid)
    .get();
  const bookingsForDate = existing.docs.filter((d) => {
    const b = d.data();
    if (b.status !== 'confirmed') return false;
    const bDate =
      (b.class_date as string) ??
      (b.created_at?.toDate ? dateFmt.format(b.created_at.toDate()) : null);
    return bDate === date;
  });

  const active = bookingsForDate.find(
    (d) => (d.data().branch_id ?? '') === bookingBranch,
  );
  if (active) {
    return {
      ok: true,
      already: true,
      bookingId: active.id,
      date,
      branchId: bookingBranch,
      className,
    };
  }
  if (bookingsForDate.length > 0) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Ya tienes esta clase reservada en otra sede — cancélala primero',
    });
  }

  const bookingRef = db().collection('bookings').doc();
  let bookedForSlot = 0;
  try {
    await db().runTransaction(async (tx) => {
      const snap = await tx.get(classRef);
      const data = snap.data() ?? {};
      const byDate = { ...(data.booked_by_date ?? {}) } as Record<
        string,
        number | Record<string, number>
      >;
      for (const k of Object.keys(byDate)) {
        if (k < today) {
          tx.update(classRef, { [`booked_by_date.${k}`]: FieldValue.delete() });
        }
      }
      const rawEntry = byDate[date];
      const perBranch: Record<string, number> =
        rawEntry == null
          ? {}
          : typeof rawEntry === 'number'
            ? { [bookingBranch]: rawEntry }
            : { ...rawEntry };

      const legacyBooked =
        data.booked_by_date == null && date === today ? Number(data.booked ?? 0) : 0;
      bookedForSlot = perBranch[bookingBranch] ?? legacyBooked;
      const capacity = Number(data.capacity ?? 0);
      if (capacity > 0 && bookedForSlot >= capacity) {
        throw createError({ statusCode: 409, statusMessage: 'Cupo lleno' });
      }
      bookedForSlot += 1;
      perBranch[bookingBranch] = bookedForSlot;
      const totalToday = Object.values(perBranch).reduce((a, b) => a + b, 0);
      tx.set(bookingRef, {
        class_id: opts.classId,
        class_date: date,
        user_id: memberSnap.id,
        auth_uid: authUid,
        member_name: member.name ?? '',
        branch_id: bookingBranch,
        status: 'confirmed',
        created_at: FieldValue.serverTimestamp(),
        cancelled_at: null,
      });
      tx.update(classRef, {
        [`booked_by_date.${date}`]: perBranch,
        ...(date === today ? { booked: totalToday } : {}),
      });
    });
  } catch (e) {
    if (e && typeof e === 'object' && 'statusCode' in e) throw e;
    throw createError({ statusCode: 500, statusMessage: 'No se pudo reservar' });
  }

  return {
    ok: true,
    bookingId: bookingRef.id,
    booked: bookedForSlot,
    date,
    branchId: bookingBranch,
    className,
  };
}
