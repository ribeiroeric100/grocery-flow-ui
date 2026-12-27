export type Product = {
  id: string;
  name: string;
  description: string;
  price: number;
  oldPrice?: number;
  unit: string;
  category: string;
  imageUrl?: string;
  tag?: "promo" | "novo";
  stock: number;
  lowStockThreshold: number;
  soldByWeight: boolean;
  active: boolean;
};

export function getQuantityAmount(product: Product, quantity: number): number {
  return product.soldByWeight ? quantity / 1000 : quantity;
}

export function getQuantityTotal(product: Product, quantity: number): number {
  return Math.round(product.price * getQuantityAmount(product, quantity) * 100) / 100;
}

export function formatQuantity(product: Product, quantity: number): string {
  const amount = getQuantityAmount(product, quantity);
  return product.soldByWeight
    ? formatWeightInKg(quantity)
    : `${amount.toLocaleString("pt-BR")} ${product.unit}`;
}

export function formatSaleQuantity(product: Product, quantity: number): string {
  return product.soldByWeight ? formatWeightInKg(quantity) : String(quantity);
}

export function formatWeightInKg(grams: number): string {
  return `${(grams / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 3 })} kg`;
}

export function getQuantityStep(product: Product): number {
  return product.soldByWeight ? 100 : 1;
}

export const categories = [
  { id: "frutas", name: "Frutas", emoji: "🍎" },
  { id: "verduras", name: "Verduras", emoji: "🥬" },
  { id: "carnes", name: "Carnes", emoji: "🥩" },
  { id: "padaria", name: "Padaria", emoji: "🥖" },
  { id: "laticinios", name: "Laticínios", emoji: "🥛" },
  { id: "bebidas", name: "Bebidas", emoji: "🧃" },
  { id: "mercearia", name: "Mercearia", emoji: "🍚" },
  { id: "limpeza", name: "Limpeza", emoji: "🧴" },
];

export const categoryTabs = [
  { id: "ofertas", name: "Ofertas" },
  { id: "hortifruti", name: "Hortifruti" },
  { id: "carnes", name: "Açougue" },
  { id: "padaria", name: "Padaria" },
  { id: "laticinios", name: "Frios e laticínios" },
  { id: "mercearia", name: "Mercearia" },
  { id: "bebidas", name: "Bebidas" },
  { id: "limpeza", name: "Limpeza" },
];

export const formatBRL = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export const isUnitBasedProduct = (product: Product) => !product.soldByWeight;
