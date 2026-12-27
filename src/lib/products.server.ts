import { randomUUID } from "node:crypto";
import {
  InvalidInputError,
  InvalidSpreadsheetError,
  readSheet,
  SheetNotFoundError,
} from "read-excel-file/node";
import type { SqlDatabase } from "./database.server";
import type { Product } from "./products";
import { getDatabase } from "./orders.server";
import { isValidImageDataUrl } from "./image-validation.server";

type ProductRow = {
  id: string;
  name: string;
  description: string;
  price_cents: number;
  promo_price_cents: number | null;
  category: string;
  unit: string;
  stock: number | null;
  low_stock_threshold: number;
  sold_by_weight: number;
  image_url: string | null;
  active: number;
};

export type SaveProductInput = {
  id?: string;
  name: string;
  description: string;
  price: string;
  promoPrice: string;
  category: string;
  unit: string;
  stock: number;
  lowStockThreshold: number;
  soldByWeight: boolean;
  imageUrl: string | null;
  active: boolean;
};

export class ProductManagementError extends Error {
  readonly code:
    | "not_found"
    | "invalid_image"
    | "invalid_price"
    | "invalid_stock"
    | "invalid_csv"
    | "duplicate_product";

  constructor(
    code:
      | "not_found"
      | "invalid_image"
      | "invalid_price"
      | "invalid_stock"
      | "invalid_csv"
      | "duplicate_product",
  ) {
    super(code);
    this.name = "ProductManagementError";
    this.code = code;
  }
}

function parseCsv(csv: string, delimiter: string): string[][] {
  const rows: string[][] = [[]];
  let value = "";
  let quoted = false;
  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        value += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        value += character;
      }
    } else if (character === '"' && value.length === 0) {
      quoted = true;
    } else if (character === delimiter) {
      rows[rows.length - 1].push(value);
      value = "";
    } else if (character === "\r" || character === "\n") {
      rows[rows.length - 1].push(value);
      value = "";
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
      rows.push([]);
    } else {
      value += character;
    }
  }
  if (quoted) throw new ProductManagementError("invalid_csv");
  rows[rows.length - 1].push(value);
  if (rows[rows.length - 1].every((cell) => !cell.trim())) rows.pop();
  return rows;
}

function normalizeHeader(header: string): string {
  const normalized = header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return normalized === "image_url" ? "imagem_url" : normalized;
}

type SpreadsheetFormat = "csv" | "xlsx";
type SpreadsheetCell = string | number | boolean | Date | null;

async function parseSpreadsheet(content: string, format: SpreadsheetFormat): Promise<string[][]> {
  if (format === "csv") {
    if (Buffer.byteLength(content, "utf8") > 1_048_576) {
      throw new ProductManagementError("invalid_csv");
    }
    const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
    const delimiter = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";
    return parseCsv(content, delimiter);
  }

  if (
    content.length > 1_400_000 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content)
  ) {
    throw new ProductManagementError("invalid_csv");
  }
  const workbook = Buffer.from(content, "base64");
  if (workbook.length > 1_048_576 || workbook.toString("base64") !== content) {
    throw new ProductManagementError("invalid_csv");
  }
  let rows: SpreadsheetCell[][];
  try {
    rows = await readSheet(workbook, { trim: false });
  } catch (error) {
    if (
      error instanceof InvalidInputError ||
      error instanceof InvalidSpreadsheetError ||
      error instanceof SheetNotFoundError
    ) {
      throw new ProductManagementError("invalid_csv");
    }
    throw error;
  }
  if (rows.length > 501 || rows.some((row) => row.length > 9)) {
    throw new ProductManagementError("invalid_csv");
  }
  return rows.map((row) =>
    row.map((cell) => {
      if (cell === null) return "";
      if (typeof cell === "string" || typeof cell === "number" || typeof cell === "boolean") {
        return String(cell);
      }
      throw new ProductManagementError("invalid_csv");
    }),
  );
}

export async function importProducts(
  db: SqlDatabase,
  content: string,
  format: SpreadsheetFormat,
): Promise<number> {
  const rows = await parseSpreadsheet(content, format);
  const headers = rows.shift()?.map(normalizeHeader);
  const requiredHeaders = ["nome", "descricao", "preco", "categoria", "unidade", "estoque"];
  const supportedHeaders = [...requiredHeaders, "limite_estoque_baixo", "imagem_url", "index"];
  if (
    !headers ||
    requiredHeaders.some((header) => !headers.includes(header)) ||
    headers.some((header) => !supportedHeaders.includes(header)) ||
    new Set(headers).size !== headers.length ||
    rows.length === 0 ||
    rows.length > 500
  ) {
    throw new ProductManagementError("invalid_csv");
  }

  const index = (header: string) => headers.indexOf(header);
  const imported = rows.map((row) => {
    if (row.length > headers.length || (format === "csv" && row.length !== headers.length)) {
      throw new ProductManagementError("invalid_csv");
    }
    const normalizedRow =
      format === "xlsx" ? [...row, ...Array(headers.length - row.length).fill("")] : row;
    const name = normalizedRow[index("nome")].trim();
    const description = normalizedRow[index("descricao")].trim();
    const price = normalizedRow[index("preco")].trim();
    const category = normalizeHeader(normalizedRow[index("categoria")].trim());
    const unit = normalizedRow[index("unidade")].trim();
    const stock = Number(normalizedRow[index("estoque")]);
    const thresholdIndex = index("limite_estoque_baixo");
    const thresholdValue = thresholdIndex < 0 ? "" : normalizedRow[thresholdIndex].trim();
    const lowStockThreshold = thresholdValue ? Number(thresholdValue) : 10;
    const imageIndex = index("imagem_url");
    const imageUrl = imageIndex < 0 ? null : normalizedRow[imageIndex].trim() || null;
    if (
      !name ||
      name.length > 120 ||
      description.length > 500 ||
      !unit ||
      unit.length > 30 ||
      ![
        "frutas",
        "verduras",
        "carnes",
        "padaria",
        "laticinios",
        "bebidas",
        "mercearia",
        "limpeza",
      ].includes(category) ||
      !Number.isSafeInteger(stock) ||
      stock < 0 ||
      !Number.isSafeInteger(lowStockThreshold) ||
      lowStockThreshold < 0
    ) {
      throw new ProductManagementError("invalid_csv");
    }
    const priceCents = parseMoney(price);
    if (priceCents === null || priceCents <= 0) {
      throw new ProductManagementError("invalid_csv");
    }
    validateImageUrl(imageUrl);
    return {
      id: randomUUID(),
      name,
      description,
      priceCents,
      category,
      unit,
      stock,
      lowStockThreshold,
      imageUrl,
    };
  });

  const names = new Set<string>();
  for (const product of imported) {
    const normalizedName = product.name.toLocaleLowerCase("pt-BR");
    if (names.has(normalizedName)) throw new ProductManagementError("duplicate_product");
    names.add(normalizedName);
  }

  return db.transaction(async (transaction) => {
    const existing = await transaction.query<{ name: string }>("SELECT name FROM products");
    const existingNames = new Set(existing.rows.map((row) => row.name.toLocaleLowerCase("pt-BR")));
    if (imported.some((product) => existingNames.has(product.name.toLocaleLowerCase("pt-BR")))) {
      throw new ProductManagementError("duplicate_product");
    }
    const now = new Date().toISOString();
    for (const product of imported) {
      await transaction.query(
        `INSERT INTO products (
          id, name, description, price_cents, category, unit, stock, low_stock_threshold,
          image_url, active, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $10, $10)`,
        [
          product.id,
          product.name,
          product.description,
          product.priceCents,
          product.category,
          product.unit,
          product.stock,
          product.lowStockThreshold,
          product.imageUrl,
          now,
        ],
      );
    }
    return imported.length;
  });
}

function mapProduct(row: ProductRow): Product {
  const hasPromo =
    row.promo_price_cents !== null &&
    row.promo_price_cents > 0 &&
    row.promo_price_cents < row.price_cents;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    price: (hasPromo ? row.promo_price_cents! : row.price_cents) / 100,
    oldPrice: hasPromo ? row.price_cents / 100 : undefined,
    unit: row.unit,
    category: row.category,
    imageUrl: row.image_url ?? undefined,
    tag: hasPromo ? "promo" : undefined,
    stock: row.stock ?? 0,
    lowStockThreshold: row.low_stock_threshold,
    soldByWeight: row.sold_by_weight === 1,
    active: row.active === 1,
  };
}

function parseMoney(value: string, optional = false): number | null {
  const normalized = value.trim().replace(",", ".");
  if (optional && !normalized) return null;
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(normalized)) {
    throw new ProductManagementError("invalid_price");
  }
  const [whole, fraction = ""] = normalized.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new ProductManagementError("invalid_price");
  return cents;
}

function validateImageUrl(imageUrl: string | null, allowLegacyDataUrl = true): void {
  if (imageUrl === null) return;
  if (imageUrl.length > 2048) {
    if (allowLegacyDataUrl && isValidImageDataUrl(imageUrl, 1_048_576)) return;
    throw new ProductManagementError("invalid_image");
  }
  if (imageUrl.startsWith("data:")) {
    if (!allowLegacyDataUrl || !isValidImageDataUrl(imageUrl, 1_048_576)) {
      throw new ProductManagementError("invalid_image");
    }
    return;
  }

  try {
    const parsed = new URL(imageUrl);
    if (
      parsed.protocol !== "https:" ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.hostname === "localhost" ||
      parsed.hostname.endsWith(".localhost") ||
      parsed.hostname.endsWith(".local")
    ) {
      throw new ProductManagementError("invalid_image");
    }
  } catch (error) {
    if (error instanceof ProductManagementError) throw error;
    throw new ProductManagementError("invalid_image");
  }
}

export async function listActiveProducts(db: SqlDatabase = getDatabase()): Promise<Product[]> {
  const { rows } = await db.query<ProductRow>(
    `SELECT id, name, description, price_cents, promo_price_cents, category, unit,
              stock, low_stock_threshold, sold_by_weight, image_url, active
       FROM products WHERE active = 1 ORDER BY category, name`,
  );
  return rows.map(mapProduct);
}

export async function listManagedProducts(db: SqlDatabase): Promise<Product[]> {
  const { rows } = await db.query<ProductRow>(
    `SELECT id, name, description, price_cents, promo_price_cents, category, unit,
              stock, low_stock_threshold, sold_by_weight, image_url, active
       FROM products ORDER BY category, name`,
  );
  return rows.map((row) => ({ ...mapProduct(row), active: row.active === 1 }));
}

export async function saveProduct(db: SqlDatabase, input: SaveProductInput): Promise<Product> {
  const priceCents = parseMoney(input.price);
  const promoPriceCents = parseMoney(input.promoPrice, true);
  if (priceCents === null || priceCents <= 0) {
    throw new ProductManagementError("invalid_price");
  }
  if (promoPriceCents !== null && (promoPriceCents <= 0 || promoPriceCents >= priceCents)) {
    throw new ProductManagementError("invalid_price");
  }
  if (
    !Number.isSafeInteger(input.stock) ||
    input.stock < 0 ||
    (input.soldByWeight && input.stock % 100 !== 0) ||
    !Number.isSafeInteger(input.lowStockThreshold) ||
    input.lowStockThreshold < 0
  ) {
    throw new ProductManagementError("invalid_stock");
  }
  validateImageUrl(input.imageUrl);

  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  if (input.id) {
    const result = await db.query(
      `UPDATE products SET
           name = $1, description = $2, price_cents = $3, promo_price_cents = $4,
           category = $5, unit = $6, stock = $7, low_stock_threshold = $8,
           sold_by_weight = $9, image_url = $10, active = $11, updated_at = $12
         WHERE id = $13`,
      [
        input.name.trim(),
        input.description.trim(),
        priceCents,
        promoPriceCents,
        input.category,
        input.soldByWeight ? "kg" : input.unit.trim(),
        input.stock,
        input.lowStockThreshold,
        input.soldByWeight ? 1 : 0,
        input.imageUrl,
        input.active ? 1 : 0,
        now,
        input.id,
      ],
    );
    if (result.rowCount !== 1) throw new ProductManagementError("not_found");
  } else {
    await db.query(
      `INSERT INTO products (
        id, name, description, price_cents, promo_price_cents, category,
        unit, stock, low_stock_threshold, sold_by_weight, image_url, active, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        input.name.trim(),
        input.description.trim(),
        priceCents,
        promoPriceCents,
        input.category,
        input.soldByWeight ? "kg" : input.unit.trim(),
        input.stock,
        input.lowStockThreshold,
        input.soldByWeight ? 1 : 0,
        input.imageUrl,
        input.active ? 1 : 0,
        now,
        now,
      ],
    );
  }

  const { rows } = await db.query<ProductRow>(
    `SELECT id, name, description, price_cents, promo_price_cents, category, unit,
              stock, low_stock_threshold, sold_by_weight, image_url, active
       FROM products WHERE id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) throw new Error("O produto salvo não foi encontrado no banco de dados.");
  return mapProduct(row);
}

export async function deleteProduct(db: SqlDatabase, id: string): Promise<void> {
  const result = await db.query("DELETE FROM products WHERE id = $1", [id]);
  if (result.rowCount !== 1) throw new ProductManagementError("not_found");
}
