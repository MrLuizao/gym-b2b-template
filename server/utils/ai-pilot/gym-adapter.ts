import type { AiPilotConfig } from '#shared/types';

import { bookClassForMember } from '../class-booking';
import { db, toClass, toTrainer } from '../db';

const TZ = 'America/Mexico_City';

function formatMinutes(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatMinutesRange(startMin: number, endMin: number): string {
  if (!startMin && !endMin) return 'Por confirmar';
  if (!endMin || endMin <= startMin) return formatMinutes(startMin);
  return `${formatMinutes(startMin)} a ${formatMinutes(endMin)}`;
}

export function todayCDMX(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: {
    type: 'OBJECT';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface BusinessSnapshot {
  classes: Array<{
    id: string;
    name: string;
    coach: string;
    room: string;
    time: string;
    startMinutes: number;
    endMinutes: number;
    capacity: number;
    branchIds: string[];
    branchSchedules: Array<{
      branchId: string;
      time: string;
      room: string;
    }>;
  }>;
  plans: Array<{
    id: string;
    name: string;
    price: number;
    allBranches: boolean;
    features: string[];
  }>;
  branches: Array<{
    id: string;
    name: string;
    address: string;
    status: string;
    currentCapacity: number;
    maxCapacity: number;
    schedule: string;
  }>;
}

/// Caché ligero en memoria (60s) para no consultar el catálogo en cada turno.
let snapshotCache: { data: BusinessSnapshot; at: number } | null = null;
const SNAPSHOT_TTL_MS = 60_000;

export async function getBusinessSnapshot(): Promise<BusinessSnapshot> {
  if (snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) {
    return snapshotCache.data;
  }

  const [classesSnap, plansSnap, branchesSnap] = await Promise.all([
    db().collection('classes').get(),
    db().collection('plans').get(),
    db().collection('branches').get(),
  ]);

  const classes = classesSnap.docs
    .filter((d) => d.data().active !== false)
    .map((d) => {
      const c = toClass(d);
      const rawBt = (d.data().branch_times as Record<string, { start_minutes?: number; end_minutes?: number; room?: string }> | undefined) ?? {};
      const branchSchedules = c.branchIds.map((bId) => {
        const bt = rawBt[bId];
        const s = Number(bt?.start_minutes ?? c.startMinutes);
        const e = Number(bt?.end_minutes ?? c.endMinutes);
        return {
          branchId: bId,
          time: formatMinutesRange(s, e),
          room: String(bt?.room ?? c.room ?? ''),
        };
      });
      return {
        id: c.id,
        name: c.name,
        coach: c.coach || 'Staff',
        room: c.room || '',
        time: formatMinutesRange(c.startMinutes, c.endMinutes),
        startMinutes: c.startMinutes,
        endMinutes: c.endMinutes,
        capacity: c.capacity || 15,
        branchIds: c.branchIds,
        branchSchedules,
      };
    });

  const plans = plansSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: String(data.name ?? d.id),
      price: Number(data.price ?? 0),
      allBranches: Boolean(data.all_branches),
      features: Array.isArray(data.features) ? data.features.map(String) : [],
    };
  });

  const branches = branchesSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: String(data.name ?? d.id),
      address: String(data.address ?? ''),
      status: String(data.status ?? 'OPEN'),
      currentCapacity: Number(data.current_capacity ?? 0),
      maxCapacity: Number(data.max_capacity ?? 100),
      schedule: String(data.schedule ?? ''),
    };
  });

  const data: BusinessSnapshot = { classes, plans, branches };
  snapshotCache = { data, at: Date.now() };
  return data;
}

/// Declaraciones de herramientas (Gemini Function Calling) para el gimnasio.
export function getGymToolDeclarations(cfg: AiPilotConfig): GeminiFunctionDeclaration[] {
  const declarations: GeminiFunctionDeclaration[] = [
    {
      name: 'list_classes_and_plans',
      description:
        'Devuelve el catálogo actualizado de clases grupales (con su class_id, entrenador, horario y cupo) y los planes de membresía vigentes.',
      parameters: {
        type: 'OBJECT',
        properties: {},
      },
    },
    {
      name: 'get_on_duty_trainers',
      description:
        'Consulta en tiempo real qué entrenadores/coaches están actualmente en turno (is_on_duty), su especialidad, turno (MAÑANA/TARDE/NOCHE) y sedes asignadas.',
      parameters: {
        type: 'OBJECT',
        properties: {
          branch_id: {
            type: 'STRING',
            description: 'ID opcional de la sede. Si se omite, devuelve de todas las sedes.',
          },
          only_on_duty: {
            type: 'BOOLEAN',
            description: 'true para ver solo los que están en turno ahora (default: true); false para listar todo el equipo.',
          },
        },
      },
    },
    {
      name: 'escalate_to_human',
      description:
        'Transfiere la conversación al equipo humano de recepción. Úsala SIEMPRE que el socio pida hablar con una persona, reporte una queja o problema urgente, quiera cancelar/modificar un pago o membresía, o cuando no tengas certeza para responder.',
      parameters: {
        type: 'OBJECT',
        properties: {
          reason: {
            type: 'STRING',
            description:
              'Motivo breve de la escalación para recepción (ej. "Socio solicita hablar con asesor", "Duda sobre cobro").',
          },
        },
        required: ['reason'],
      },
    },
  ];

  if (cfg.tools.checkOccupancy) {
    declarations.push({
      name: 'check_branch_occupancy',
      description:
        'Consulta el aforo en tiempo real (personas actuales, capacidad máxima, porcentaje de ocupación y estado abierta/cerrada) de las sedes del gimnasio.',
      parameters: {
        type: 'OBJECT',
        properties: {
          branch_id: {
            type: 'STRING',
            description: 'ID opcional de la sede. Si se omite, devuelve todas las sedes.',
          },
        },
      },
    });
  }

  if (cfg.tools.checkAvailability) {
    declarations.push({
      name: 'check_class_availability',
      description:
        'Consulta el cupo disponible en tiempo real de una clase grupal para una fecha específica (YYYY-MM-DD) y sede.',
      parameters: {
        type: 'OBJECT',
        properties: {
          class_id: {
            type: 'STRING',
            description: 'ID exacto de la clase obtenido del catálogo.',
          },
          date: {
            type: 'STRING',
            description: 'Fecha en formato YYYY-MM-DD (zona horaria México). Si se omite, usa hoy.',
          },
          branch_id: {
            type: 'STRING',
            description: 'ID opcional de la sede para consultar cupo específico.',
          },
        },
        required: ['class_id'],
      },
    });
  }

  if (cfg.tools.bookClass) {
    declarations.push({
      name: 'book_class_for_member',
      description:
        'Reserva un lugar en una clase grupal para el socio actual en una fecha específica (YYYY-MM-DD, máximo 8 días adelante). Úsala cuando el socio confirme la clase y fecha que desea reservar.',
      parameters: {
        type: 'OBJECT',
        properties: {
          class_id: {
            type: 'STRING',
            description: 'ID exacto de la clase obtenido del catálogo.',
          },
          date: {
            type: 'STRING',
            description: 'Fecha en formato YYYY-MM-DD (zona horaria México). Si se omite, usa hoy.',
          },
          branch_id: {
            type: 'STRING',
            description: 'ID opcional de la sede. Si se omite, usa la sede del socio.',
          },
        },
        required: ['class_id'],
      },
    });
  }

  return declarations;
}

export interface ToolExecutionOutcome {
  result: Record<string, unknown>;
  escalateReason?: string;
}

export async function executeGymTool(
  name: string,
  args: Record<string, unknown>,
  ctx: { branchId?: string | null; memberId?: string | null; dryRun?: boolean },
): Promise<ToolExecutionOutcome> {
  if (name === 'list_classes_and_plans') {
    const snap = await getBusinessSnapshot();
    return {
      result: {
        classes: snap.classes,
        plans: snap.plans,
        branches: snap.branches.map((b) => ({
          id: b.id,
          name: b.name,
          address: b.address,
          schedule: b.schedule,
          status: b.status,
        })),
      },
    };
  }

  if (name === 'get_on_duty_trainers') {
    const requestedBranchId = String(args.branch_id ?? '').trim();
    const onlyOnDuty = args.only_on_duty !== false;

    const snap = await db().collection('trainers').get();
    const trainers = snap.docs
      .map(toTrainer)
      .filter((t) => (!requestedBranchId || t.branchIds.includes(requestedBranchId)))
      .filter((t) => (!onlyOnDuty || t.isOnDuty))
      .map((t) => ({
        id: t.id,
        name: t.name,
        specialty: t.specialty,
        shift: t.shift,
        isOnDuty: t.isOnDuty,
        branchIds: t.branchIds,
      }));

    return {
      result: {
        onlyOnDuty,
        count: trainers.length,
        trainers,
      },
    };
  }

  if (name === 'escalate_to_human') {
    const reason = String(args.reason ?? 'Solicitud de atención humana').trim().slice(0, 180);
    return {
      result: { escalated: true, reason },
      escalateReason: reason || 'Solicitud de atención humana',
    };
  }

  if (name === 'check_branch_occupancy') {
    const requestedBranchId = String(args.branch_id ?? '').trim();
    const branchesSnap = await db().collection('branches').get();
    const list = branchesSnap.docs
      .filter((d) => !requestedBranchId || d.id === requestedBranchId)
      .map((d) => {
        const b = d.data();
        const current = Number(b.current_capacity ?? 0);
        const max = Math.max(1, Number(b.max_capacity ?? 100));
        const pct = Math.min(100, Math.round((current / max) * 100));
        return {
          id: d.id,
          name: String(b.name ?? d.id),
          status: String(b.status ?? 'OPEN'),
          currentCapacity: current,
          maxCapacity: max,
          occupancyPct: pct,
          address: String(b.address ?? ''),
          schedule: String(b.schedule ?? ''),
        };
      });

    if (list.length === 0) {
      return { result: { error: 'No se encontró la sede solicitada.' } };
    }
    return { result: { branches: list } };
  }

  if (name === 'check_class_availability') {
    const classId = String(args.class_id ?? '').trim();
    const dateKey =
      typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
        ? args.date
        : todayCDMX();
    const targetBranch = String(args.branch_id ?? ctx.branchId ?? '').trim();

    if (!classId) {
      return { result: { error: 'Falta class_id para consultar disponibilidad.' } };
    }

    const classSnap = await db().collection('classes').doc(classId).get();
    if (!classSnap.exists) {
      return { result: { error: `No existe la clase con id "${classId}".` } };
    }

    const c = classSnap.data()!;
    const capacity = Number(c.capacity ?? 15);
    const bookedByDate = (c.booked_by_date as Record<string, unknown> | undefined) ?? {};
    const dayEntry = bookedByDate[dateKey];

    let booked = 0;
    if (typeof dayEntry === 'number') {
      booked = dayEntry;
    } else if (dayEntry && typeof dayEntry === 'object') {
      const map = dayEntry as Record<string, unknown>;
      if (targetBranch && typeof map[targetBranch] === 'number') {
        booked = Number(map[targetBranch]);
      } else {
        booked = Object.values(map).reduce<number>((sum, v) => sum + Number(v || 0), 0);
      }
    }

    const availableSpots = Math.max(0, capacity - booked);
    const branchTimes =
      (c.branch_times as Record<string, { start_minutes?: number; end_minutes?: number; room?: string }> | undefined) ?? {};
    const bt = targetBranch ? branchTimes[targetBranch] : undefined;
    const startMin = Number(bt?.start_minutes ?? c.start_minutes ?? 0);
    const endMin = Number(bt?.end_minutes ?? c.end_minutes ?? 0);
    const scheduleTime = formatMinutesRange(startMin, endMin);
    const room = String(bt?.room ?? c.room ?? '');

    return {
      result: {
        classId,
        name: String(c.name ?? classId),
        coach: String(c.coach ?? 'Staff'),
        date: dateKey,
        schedule: scheduleTime,
        room,
        capacity,
        booked,
        availableSpots,
        hasAvailability: availableSpots > 0,
      },
    };
  }

  if (name === 'book_class_for_member') {
    const classId = String(args.class_id ?? '').trim();
    const dateKey =
      typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date)
        ? args.date
        : todayCDMX();
    const branchId = String(args.branch_id ?? ctx.branchId ?? '').trim() || undefined;

    if (!classId) {
      return { result: { error: 'Falta class_id para realizar la reserva.' } };
    }

    if (ctx.dryRun || !ctx.memberId) {
      const snap = await db().collection('classes').doc(classId).get();
      if (!snap.exists) {
        return { result: { error: `No existe la clase "${classId}".` } };
      }
      return {
        result: {
          ok: true,
          simulated: true,
          bookingId: 'SIM-BOOKING',
          className: String(snap.data()?.name ?? classId),
          date: dateKey,
          branchId: branchId ?? 'sede-principal',
        },
      };
    }

    try {
      const booked = await bookClassForMember({
        uidOrMemberId: ctx.memberId,
        classId,
        date: dateKey,
        branchId,
      });
      return { result: { ...booked } };
    } catch (err: unknown) {
      const msg =
        (err as { statusMessage?: string; message?: string })?.statusMessage ??
        (err as { message?: string })?.message ??
        'No se pudo completar la reserva.';
      return { result: { ok: false, error: msg } };
    }
  }

  return { result: { error: `Herramienta desconocida: ${name}` } };
}
