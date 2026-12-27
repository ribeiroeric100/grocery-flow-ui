type CashChangeError = "required" | "invalid" | "below_total" | null;
export type CashChangeMode = "change" | "none" | null;
export type CashPaymentError = Exclude<CashChangeError, null> | "choice_required" | null;

const validAreaCodes = new Set([
  "11",
  "12",
  "13",
  "14",
  "15",
  "16",
  "17",
  "18",
  "19",
  "21",
  "22",
  "24",
  "27",
  "28",
  "31",
  "32",
  "33",
  "34",
  "35",
  "37",
  "38",
  "41",
  "42",
  "43",
  "44",
  "45",
  "46",
  "47",
  "48",
  "49",
  "51",
  "53",
  "54",
  "55",
  "61",
  "62",
  "63",
  "64",
  "65",
  "66",
  "67",
  "68",
  "69",
  "71",
  "73",
  "74",
  "75",
  "77",
  "79",
  "81",
  "82",
  "83",
  "84",
  "85",
  "86",
  "87",
  "88",
  "89",
  "91",
  "92",
  "93",
  "94",
  "95",
  "96",
  "97",
  "98",
  "99",
]);

function brazilianPhoneDigits(value: string): string | null {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("55") && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  if (!validAreaCodes.has(digits.slice(0, 2))) return null;
  const subscriber = digits.slice(2);
  if (digits.length === 11 ? !/^9\d{8}$/.test(subscriber) : !/^[2-5]\d{7}$/.test(subscriber)) {
    return null;
  }
  return digits;
}

export function isValidBrazilianPhone(value: string): boolean {
  return brazilianPhoneDigits(value) !== null;
}

export function normalizeBrazilianPhone(value: string): string | null {
  const digits = brazilianPhoneDigits(value);
  return digits ? `+55${digits}` : null;
}

export function formatBrazilianPhone(value: string): string {
  let digits = value.replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length > 11) digits = digits.slice(2);
  digits = digits.slice(0, 11);
  if (digits.length <= 2) return digits;
  const areaCode = digits.slice(0, 2);
  const subscriber = digits.slice(2);
  if (subscriber.length <= 4) return `(${areaCode}) ${subscriber}`;
  const split = subscriber.length > 8 ? 5 : 4;
  return `(${areaCode}) ${subscriber.slice(0, split)}-${subscriber.slice(split)}`;
}

function validateCashChange(total: number, cashAmount: string): CashChangeError {
  if (!cashAmount.trim()) return "required";

  const amount = Number(cashAmount);
  if (!Number.isFinite(amount)) return "invalid";

  const totalCents = Math.round(total * 100);
  const amountCents = Math.round(amount * 100);
  if (!Number.isSafeInteger(amountCents)) return "invalid";
  if (amountCents < totalCents) return "below_total";

  return null;
}

export function validateCashPayment(
  mode: CashChangeMode,
  total: number,
  cashAmount: string,
): CashPaymentError {
  if (mode === null) return "choice_required";
  if (mode === "none") return null;
  return validateCashChange(total, cashAmount);
}
