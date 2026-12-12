import { bookClassForMember } from '../../../utils/class-booking';
import { rateLimit } from '../../../utils/rate-limit';
import { requireUser } from '../../../utils/staff-auth';

/// Reserva de clase por OCURRENCIA (fecha CDMX).
export default defineEventHandler(async (event) => {
  const { uid } = await requireUser(event);
  await rateLimit(`book:${uid}`, 20, 60_000);
  const classId = getRouterParam(event, 'id') ?? '';
  const body = await readBody<{ date?: string; branchId?: string }>(event);

  const result = await bookClassForMember({
    uidOrMemberId: uid,
    classId,
    date: body?.date,
    branchId: body?.branchId,
  });

  if (result.already) {
    return { ok: true, already: true, bookingId: result.bookingId };
  }
  return {
    ok: true,
    bookingId: result.bookingId,
    booked: result.booked,
    date: result.date,
    branchId: result.branchId,
  };
});
