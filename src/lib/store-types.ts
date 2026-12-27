export const storeDays = [
  "segunda",
  "terca",
  "quarta",
  "quinta",
  "sexta",
  "sabado",
  "domingo",
] as const;

export type StoreDay = (typeof storeDays)[number];
export type OpeningHours = Record<StoreDay, { open: boolean; opensAt: string; closesAt: string }>;
export const maxDeliveryFeeCents = 2_147_483_647;

const dayByEnglishName: Record<string, StoreDay> = {
  Monday: "segunda",
  Tuesday: "terca",
  Wednesday: "quarta",
  Thursday: "quinta",
  Friday: "sexta",
  Saturday: "sabado",
  Sunday: "domingo",
};

export function isStoreOpenNow(hours: OpeningHours, now = new Date()): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const day = dayByEnglishName[values.weekday ?? ""];
  const schedule = day ? hours[day] : undefined;
  if (!schedule?.open) return false;
  const currentMinutes = Number(values.hour) * 60 + Number(values.minute);
  const opensAt = Number(schedule.opensAt.slice(0, 2)) * 60 + Number(schedule.opensAt.slice(3));
  const closesAt = Number(schedule.closesAt.slice(0, 2)) * 60 + Number(schedule.closesAt.slice(3));
  return currentMinutes >= opensAt && currentMinutes < closesAt;
}

const weekdayLabels = {
  segunda: "Segunda-feira",
  terca: "Terça-feira",
  quarta: "Quarta-feira",
  quinta: "Quinta-feira",
  sexta: "Sexta-feira",
} as const;
const weekdayShortLabels = {
  segunda: "Segunda",
  terca: "Terça",
  quarta: "Quarta",
  quinta: "Quinta",
  sexta: "Sexta",
} as const;
const weekdayDays = ["segunda", "terca", "quarta", "quinta", "sexta"] as const;

export function formatOpeningHours(hours: OpeningHours): string[] {
  const lines: string[] = [];
  let index = 0;
  while (index < weekdayDays.length) {
    const day = weekdayDays[index];
    const schedule = hours[day];
    if (!schedule.open) {
      index += 1;
      continue;
    }

    let end = index;
    while (end + 1 < weekdayDays.length) {
      const nextSchedule = hours[weekdayDays[end + 1]];
      if (
        !nextSchedule.open ||
        nextSchedule.opensAt !== schedule.opensAt ||
        nextSchedule.closesAt !== schedule.closesAt
      ) {
        break;
      }
      end += 1;
    }

    const lastDay = weekdayDays[end];
    const label =
      index === 0 && end === weekdayDays.length - 1
        ? "Segunda a sexta"
        : index === end
          ? weekdayLabels[day]
          : `${weekdayShortLabels[day]} a ${weekdayShortLabels[lastDay]}`;
    lines.push(`${label} ${schedule.opensAt}–${schedule.closesAt}`);
    index = end + 1;
  }

  for (const day of ["sabado", "domingo"] as const) {
    const schedule = hours[day];
    if (schedule.open) {
      const label = day === "sabado" ? "Sábado" : "Domingo";
      lines.push(`${label} ${schedule.opensAt}–${schedule.closesAt}`);
    }
  }
  return lines;
}

export const couponCategoryScopes = [
  "all",
  "hortifruti",
  "carnes",
  "padaria",
  "laticinios",
  "bebidas",
  "mercearia",
  "limpeza",
] as const;
export type CouponCategoryScope = (typeof couponCategoryScopes)[number];

export type ManagedBanner = {
  id: string;
  title: string;
  imageDataUrl: string;
  mobileImageDataUrl: string | null;
  destination: string;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
};

export type ManagedCoupon = {
  code: string;
  categoryScope: CouponCategoryScope;
  discountType: "percent" | "fixed";
  discountValue: number;
  minimumOrderCents: number;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  usageCount: number;
  active: boolean;
};

export type StoreSettings = {
  phone: string;
  deliveryFeeCents: number;
  hours: OpeningHours;
  hoursConfigured: boolean;
};
