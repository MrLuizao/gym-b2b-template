import type { AiPilotConfig } from '#shared/types';

import { saveAiPilotConfig } from '../../utils/ai-pilot/config';
import { requireAdmin, requireStaff } from '../../utils/staff-auth';

/// PUT /api/ai-pilot/config - guarda configuración del Piloto IA (solo ADMIN).
export default defineEventHandler(async (event): Promise<{ config: AiPilotConfig }> => {
  const staff = await requireStaff(event);
  requireAdmin(staff);
  const body = (await readBody<Partial<AiPilotConfig>>(event)) ?? {};
  const config = await saveAiPilotConfig(body);
  return { config };
});
