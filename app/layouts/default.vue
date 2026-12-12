<script setup lang="ts">
import {
  BarChart3,
  Bell,
  Bot,
  Brain,
  CalendarDays,
  CreditCard,
  DoorClosed,
  Dumbbell,
  Gift,
  Handshake,
  LayoutDashboard,
  LogOut,
  MapPin,
  Medal,
  Megaphone,
  MessageCircle,
  ScanLine,
  Users,
  X,
} from '@lucide/vue';
import type { Component } from 'vue';
import type { Branch } from '#shared/types';
import type { StaffRole } from '~/composables/useAuth';

const route = useRoute();
const { session, logout } = useAuth();
const { unreadCount, lastAlert, start, dismissAlert } = useSupportUnread();

const logoutConfirmOpen = ref(false);
/// Wipe de salida — espejo del login: el panel oscuro entra desde la
/// derecha, cubre la app y debajo se navega a /login.
const signingOut = ref(false);

async function confirmLogout(): Promise<void> {
  logoutConfirmOpen.value = false;
  signingOut.value = true;
  await new Promise((r) => setTimeout(r, 700));
  await logout();
}

/// Cierre de sede desde el header — final del día: archiva los check-ins
/// abiertos de la sede a dailyStats y resetea su aforo a 0. Cualquier
/// rol puede cerrar; admin elige sede, staff opera la suya.
const closeDayOpen = ref(false);
const closingDay = ref(false);
const closeDayError = ref<string | null>(null);
const closeDayDone = ref<string | null>(null);
const closeBranches = ref<Branch[]>([]);
const closeBranchId = ref('');
const { closeDay } = useCloseDay();

const isAdmin = computed(() => session.value?.role === 'ADMIN');
const closeBranchItems = computed(() =>
  closeBranches.value.map((b) => ({ label: b.name, value: b.id })),
);

async function openCloseDay(): Promise<void> {
  closeDayError.value = null;
  closeBranchId.value = session.value?.branchId ?? '';
  if (isAdmin.value && closeBranches.value.length === 0) {
    try {
      closeBranches.value = await $api<Branch[]>('/api/branches');
    } catch {
      closeBranches.value = [];
    }
    closeBranchId.value =
      closeBranchId.value || closeBranches.value[0]?.id || '';
  }
  closeDayOpen.value = true;
}

async function confirmCloseDay(): Promise<void> {
  if (!closeBranchId.value || closingDay.value) return;
  closingDay.value = true;
  closeDayError.value = null;
  try {
    const swept = await closeDay(closeBranchId.value);
    closeDayOpen.value = false;
    closeDayDone.value =
      swept === 0
        ? 'Aforo en 0 — no había check-ins por archivar'
        : `Sede cerrada — ${swept} check-in${swept === 1 ? '' : 's'} archivado${swept === 1 ? '' : 's'} y aforo en 0`;
    setTimeout(() => (closeDayDone.value = null), 6000);
  } catch (cause) {
    closeDayError.value =
      cause instanceof Error ? cause.message : 'No se pudo cerrar la sede';
  } finally {
    closingDay.value = false;
  }
}

type NavItem = {
  to: string;
  label: string;
  icon: Component;
  roles: StaffRole[];
};

const navGroups: { label: string | null; items: NavItem[] }[] = [
  {
    label: null,
    items: [
      {
        to: '/',
        label: 'Dashboard',
        icon: LayoutDashboard,
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
      {
        to: '/recepcion',
        label: 'Recepción',
        icon: ScanLine,
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
    ],
  },
  {
    label: 'Operación',
    items: [
      {
        to: '/sedes',
        label: 'Sedes',
        icon: MapPin,
        roles: ['ADMIN', 'MANAGER'],
      },
      {
        to: '/clases',
        label: 'Clases',
        icon: CalendarDays,
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
      {
        to: '/entrenadores',
        label: 'Entrenadores',
        icon: Medal,
        roles: ['ADMIN', 'MANAGER'],
      },
    ],
  },
  {
    label: 'Miembros',
    items: [
      {
        to: '/socios',
        label: 'Socios',
        icon: Users,
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
      {
        to: '/membresias',
        label: 'Membresías',
        icon: CreditCard,
        // Recepción ve el catálogo (read-only) para cotizar altas.
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
      {
        to: '/recompensas',
        label: 'Recompensas',
        icon: Gift,
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
      {
        to: '/soporte',
        label: 'Soporte',
        icon: MessageCircle,
        roles: ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      },
      {
        to: '/piloto-ia',
        label: 'Piloto IA',
        icon: Bot,
        roles: ['ADMIN', 'MANAGER'],
      },
      {
        to: '/retencion',
        label: 'IA Reportes',
        icon: Brain,
        roles: ['ADMIN', 'MANAGER'],
      },
    ],
  },
  {
    label: 'Comercial',
    items: [
      {
        to: '/publicidad',
        label: 'Publicidad',
        icon: Handshake,
        roles: ['ADMIN', 'MANAGER'],
      },
      {
        to: '/cms',
        label: 'CMS & Push',
        icon: Megaphone,
        roles: ['ADMIN', 'MANAGER'],
      },
      {
        to: '/reportes',
        label: 'Reportes',
        icon: BarChart3,
        roles: ['ADMIN', 'MANAGER'],
      },
    ],
  },
];

const runtimeConfig = useRuntimeConfig();

const visibleGroups = computed(() =>
  navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        // Módulo de Retención: solo visible si el programador lo activó para este cliente
        if (item.to === '/retencion' && !runtimeConfig.public.features?.churnRetention) {
          return false;
        }
        // Módulo Piloto IA: solo visible si el programador activó AI_AUTOPILOT_ENABLED
        if (item.to === '/piloto-ia' && !runtimeConfig.public.features?.aiAutopilot) {
          return false;
        }
        return item.roles.includes(session.value?.role ?? 'RECEPTIONIST');
      }),
    }))
    .filter((group) => group.items.length > 0),
);

const navItems = navGroups.flatMap((group) => group.items);

const pageTitle = computed(() => {
  const item = navItems.find(
    (item) =>
      route.path === item.to ||
      (item.to !== '/' && route.path.startsWith(`${item.to}/`)),
  );
  return item?.label ?? 'RIR-HUB';
});

onMounted(() => {
  // Listener global de mensajes de soporte — vive mientras la sesión
  // esté activa, alimenta el badge del menú y el toast de alerta.
  start();
});
</script>

<template>
  <div class="min-h-screen bg-base">
    <aside
      class="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-stroke bg-surface md:flex"
    >
      <div class="border-b border-stroke px-5 py-5">
        <NuxtLink to="/" class="group block">
          <RirhubLogo size="md" tagline="B2B & DMS" />
        </NuxtLink>
      </div>

      <nav class="flex-1 space-y-5 overflow-y-auto px-3 py-5">
        <div v-for="group in visibleGroups" :key="group.label ?? 'main'">
          <p
            v-if="group.label"
            class="mb-1.5 px-3 text-[9px] font-black uppercase tracking-[0.2em] text-text-dim"
          >
            {{ group.label }}
          </p>
          <div class="space-y-1">
            <NuxtLink
              v-for="item in group.items"
              :key="item.to"
              :to="item.to"
              class="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition"
              :class="
                route.path === item.to
                  ? 'bg-gradient-to-r from-violet-500/15 to-pink-500/10 text-white font-bold border-l-2 border-violet-500 shadow-sm'
                  : 'text-text-muted hover:bg-white/5 hover:text-text-primary'
              "
            >
              <span
                class="h-4 w-1 rounded-full"
                :class="
                  route.path === item.to
                    ? 'bg-gradient-to-b from-[#6d5df1] to-[#ec4899]'
                    : 'bg-transparent'
                "
              />
              <component :is="item.icon" class="h-4 w-4" />
              {{ item.label }}
              <span
                v-if="item.to === '/soporte' && unreadCount > 0"
                class="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-black text-white"
              >
                {{ unreadCount }}
              </span>
            </NuxtLink>
          </div>
        </div>
      </nav>

      <div class="border-t border-stroke px-4 py-4">
        <div class="flex items-center gap-3">
          <div
            class="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-tr from-[#6d5df1]/30 via-[#8b5cf6]/20 to-[#ec4899]/30 text-[11px] font-black text-white border border-white/10"
          >
            {{ (session?.name ?? 'ST').slice(0, 2).toUpperCase() }}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-xs font-bold text-text-primary">
              {{ session?.name }}
            </p>
            <p class="truncate text-[10px] text-text-dim">
              {{ session?.email }}
            </p>
          </div>
          <button
            class="rounded-lg p-1.5 text-text-dim transition hover:bg-white/5 hover:text-accent"
            title="Cerrar sesión"
            @click="logoutConfirmOpen = true"
          >
            <LogOut class="h-4 w-4" />
          </button>
        </div>
        <NuxtLink
          to="/legal/aviso-privacidad"
          class="mt-3 block text-center text-[10px] text-text-dim underline underline-offset-2 transition hover:text-text-primary"
        >
          Aviso de privacidad
        </NuxtLink>
      </div>
    </aside>

    <div class="flex min-h-screen flex-col md:pl-60">
      <header
        class="sticky top-0 z-20 flex h-16 items-center gap-4 border-b border-stroke bg-surface/90 px-6 backdrop-blur"
      >
        <h1 class="text-base font-black tracking-tight text-text-primary">{{ pageTitle }}</h1>
        <div class="ml-auto flex items-center gap-3">
          <span
            class="hidden rounded-full border border-stroke bg-base px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-text-muted sm:inline-block"
          >
            {{ ROLE_LABELS[session?.role ?? 'RECEPTIONIST']
            }}{{ session?.branchName ? ` · ${session.branchName}` : '' }}
          </span>
          <button
            class="flex items-center gap-1.5 rounded-full border border-red-400/40 bg-red-400/10 px-3.5 py-2 text-[10px] font-black uppercase tracking-widest text-red-400 transition hover:bg-red-400/20"
            :title="
              isAdmin
                ? 'Cierre de día — eliges qué sede cerrar'
                : `Cierre de día de ${session?.branchName ?? 'tu sede'} — archiva check-ins y resetea el aforo`
            "
            @click="openCloseDay"
          >
            <DoorClosed class="h-4 w-4" />
            <span class="hidden sm:inline">Cerrar sede</span>
          </button>
          <!-- Avisos y avatar ocultos por ahora — sin uso real todavía.
          <button
            class="relative rounded-full border border-stroke bg-white/5 p-2 text-text-muted transition hover:text-text-primary"
            title="Avisos"
          >
            <Bell class="h-4 w-4" />
            <span
              class="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-accent"
            />
          </button>
          <div
            class="flex h-9 w-9 items-center justify-center rounded-full border border-stroke bg-white/5 text-xs font-black text-text-primary"
          >
            {{ (session?.name ?? 'ST').slice(0, 2).toUpperCase() }}
          </div>
          -->

        </div>
      </header>

      <main class="flex-1 px-6 py-6 lg:px-8">
        <slot />
      </main>
    </div>

    <UModal
      v-model:open="logoutConfirmOpen"
      title="Cerrar sesión"
      description="Saldrás del panel y tendrás que ingresar tus credenciales de nuevo."
    >
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton
            label="Cancelar"
            color="neutral"
            variant="outline"
            @click="logoutConfirmOpen = false"
          />
          <UButton
            label="Cerrar sesión"
            icon="i-lucide-log-out"
            color="primary"
            @click="confirmLogout()"
          />
        </div>
      </template>
    </UModal>

    <UModal
      v-model:open="closeDayOpen"
      title="Cerrar sede"
      description="Se archivan los check-ins abiertos en las estadísticas del día y el aforo queda en 0."
    >
      <template #body>
        <template v-if="isAdmin">
          <p class="mb-3 text-[11px] font-semibold text-text-muted">
            Como admin global no tienes sede fija — elige cuál cerrar. El
            gerente o recepcionista de cada sede también puede hacerlo desde
            su propio botón.
          </p>
          <label class="block">
            <span
              class="text-[10px] font-bold uppercase tracking-widest text-text-dim"
              >Sede a cerrar</span
            >
            <USelectMenu
              v-model="closeBranchId"
              :items="closeBranchItems"
              value-key="value"
              class="mt-1 w-full"
            />
          </label>
        </template>
        <p v-else class="text-sm font-bold text-text-primary">
          {{ session?.branchName ?? 'Tu sede' }}
        </p>
      </template>
      <template #footer>
        <p
          v-if="closeDayError"
          class="w-full text-left text-[11px] font-bold text-red-400"
        >
          {{ closeDayError }}
        </p>
        <div class="flex w-full justify-end gap-2">
          <UButton
            label="Cancelar"
            color="neutral"
            variant="outline"
            @click="closeDayOpen = false"
          />
          <UButton
            label="Cerrar sede"
            icon="i-lucide-door-closed"
            color="primary"
            :loading="closingDay"
            :disabled="!closeBranchId"
            @click="confirmCloseDay"
          />
        </div>
      </template>
    </UModal>

    <div
      v-if="closeDayDone"
      class="fixed bottom-5 right-5 z-50 rounded-xl border border-emerald-400/30 bg-surface px-4 py-3 text-xs font-bold text-emerald-400 shadow-2xl"
    >
      {{ closeDayDone }}
    </div>

    <!-- Toast de nuevo mensaje de soporte — click lleva a /soporte -->
    <Transition
      enter-active-class="transition duration-300 ease-out"
      enter-from-class="translate-y-4 opacity-0"
      enter-to-class="translate-y-0 opacity-100"
      leave-active-class="transition duration-200 ease-in"
      leave-from-class="translate-y-0 opacity-100"
      leave-to-class="translate-y-4 opacity-0"
    >
      <NuxtLink
        v-if="lastAlert"
        to="/soporte"
        class="fixed bottom-5 right-5 z-50 flex w-80 cursor-pointer items-start gap-3 rounded-xl border border-accent/40 bg-surface p-4 shadow-2xl"
        @click="dismissAlert()"
      >
        <div
          class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent/20"
        >
          <MessageCircle class="h-4 w-4 text-accent" />
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-xs font-bold text-text-primary">
            Nuevo mensaje de {{ lastAlert.memberName }}
          </p>
          <p class="mt-0.5 truncate text-[11px] text-text-muted">
            {{ lastAlert.preview }}
          </p>
        </div>
        <button
          type="button"
          class="shrink-0 cursor-pointer rounded p-0.5 text-text-dim transition hover:text-text-primary"
          @click.prevent.stop="dismissAlert()"
        >
          <X class="h-3.5 w-3.5" />
        </button>
      </NuxtLink>
    </Transition>

    <!-- Wipe de cierre de sesión — espejo del login: entra desde la
         derecha y cubre la app mientras se navega a /login -->
    <div
      class="pointer-events-none fixed inset-0 z-[60] translate-x-full bg-base transition-transform duration-700 ease-[cubic-bezier(0.7,0,0.25,1)]"
      :class="signingOut && 'translate-x-0'"
    >
      <div
        class="absolute inset-x-0 bottom-0 h-2/3 bg-[radial-gradient(ellipse_at_50%_100%,rgba(109,93,241,0.22),rgba(236,72,153,0.12),transparent_60%)]"
      />
    </div>
  </div>
</template>
