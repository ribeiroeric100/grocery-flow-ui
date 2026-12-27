import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync, backup } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getDatabase,
  getDatabasePath,
  initializeSqliteDatabase,
  type SqlDatabase,
} from "./database.server";

const maximumDatabaseBackupSize = 25 * 1024 * 1024;
const maximumBase64Length = Math.ceil(maximumDatabaseBackupSize / 3) * 4;
const sqliteHeader = Buffer.from("SQLite format 3\u0000");

const backupTables = {
  products: [
    "id",
    "name",
    "description",
    "price_cents",
    "promo_price_cents",
    "category",
    "unit",
    "stock",
    "low_stock_threshold",
    "sold_by_weight",
    "image_url",
    "active",
    "created_at",
    "updated_at",
  ],
  coupons: [
    "code",
    "discount_type",
    "discount_value",
    "minimum_order_cents",
    "starts_at",
    "ends_at",
    "usage_limit",
    "usage_count",
    "category_scope",
    "active",
  ],
  banners: [
    "id",
    "title",
    "image_data_url",
    "mobile_image_data_url",
    "destination",
    "starts_at",
    "ends_at",
    "active",
    "created_at",
    "updated_at",
  ],
  store_settings: [
    "id",
    "phone",
    "delivery_fee_cents",
    "opening_hours",
    "hours_configured",
    "updated_at",
  ],
  admin_push_subscriptions: ["endpoint", "p256dh", "auth", "created_at"],
  orders: [
    "id",
    "order_number",
    "customer_name",
    "customer_phone",
    "street",
    "street_number",
    "neighborhood",
    "address_complement",
    "payment",
    "cash_change_mode",
    "cash_amount_cents",
    "delivery_method",
    "substitution_preference",
    "delivery_fee_cents",
    "subtotal_cents",
    "discount_cents",
    "total_cents",
    "coupon_code",
    "status",
    "created_at",
  ],
  order_items: [
    "id",
    "order_id",
    "product_id",
    "product_name",
    "category",
    "unit",
    "sold_by_weight",
    "quantity",
    "unit_price_cents",
    "line_total_cents",
  ],
} as const;

type BackupTable = keyof typeof backupTables;
type SqliteValue = string | number | bigint | null | Uint8Array;
type BackupRow = Record<string, SqliteValue>;

export class DatabaseBackupError extends Error {
  constructor() {
    super("invalid_backup");
    this.name = "DatabaseBackupError";
  }
}

async function exportDatabaseToSqlite(db: SqlDatabase, destination: string): Promise<void> {
  const sqlite = new DatabaseSync(destination);
  try {
    initializeSqliteDatabase(sqlite);
    sqlite.exec("BEGIN;");
    try {
      await db.transaction(async (transaction) => {
        if (db.dialect === "postgres") {
          await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        }
        for (const table of Object.keys(backupTables) as BackupTable[]) {
          const columns = backupTables[table];
          const { rows } = await transaction.query<Record<string, unknown>>(
            `SELECT ${columns.join(", ")} FROM ${table}`,
          );
          if (rows.length === 0) continue;
          const placeholders = columns.map(() => "?").join(", ");
          const insert = sqlite.prepare(
            `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`,
          );
          for (const row of rows) {
            insert.run(...columns.map((column) => toSqliteValue(row[column])));
          }
        }
      });
      sqlite.exec("COMMIT;");
    } catch (error) {
      sqlite.exec("ROLLBACK;");
      throw error;
    }
  } finally {
    sqlite.close();
  }
}

function toSqliteValue(value: unknown): SqliteValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new Error("O banco retornou um valor incompatível com o formato de backup.");
}

export async function createDatabaseBackup(): Promise<Buffer> {
  const backupPath = join(tmpdir(), `verdemar-${randomUUID()}.sqlite`);
  let source: DatabaseSync | undefined;
  try {
    const db = getDatabase();
    if (db.dialect === "sqlite") {
      source = new DatabaseSync(getDatabasePath());
      await backup(source, backupPath);
    } else {
      await exportDatabaseToSqlite(db, backupPath);
    }
    return await readFile(backupPath);
  } finally {
    source?.close();
    await rm(backupPath, { force: true });
    await rm(`${backupPath}-wal`, { force: true });
    await rm(`${backupPath}-shm`, { force: true });
  }
}

function decodeBackup(contentBase64: string): Buffer {
  if (
    contentBase64.length > maximumBase64Length ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)
  ) {
    throw new DatabaseBackupError();
  }

  const contents = Buffer.from(contentBase64, "base64");
  if (
    contents.length > maximumDatabaseBackupSize ||
    contents.length <= sqliteHeader.length ||
    !contents.subarray(0, sqliteHeader.length).equals(sqliteHeader) ||
    contents.toString("base64") !== contentBase64
  ) {
    throw new DatabaseBackupError();
  }
  return contents;
}

function readBackupTables(path: string): Record<BackupTable, BackupRow[]> {
  const restoreDatabase = new DatabaseSync(path);
  try {
    const tables = new Set(
      (
        restoreDatabase.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
          name: string;
        }[]
      ).map((table) => table.name),
    );
    if (
      !["products", "orders", "order_items", "store_settings"].every((name) => tables.has(name))
    ) {
      throw new DatabaseBackupError();
    }

    const integrity = restoreDatabase.prepare("PRAGMA integrity_check").get() as
      | { integrity_check: string }
      | undefined;
    if (integrity?.integrity_check !== "ok") throw new DatabaseBackupError();

    initializeSqliteDatabase(restoreDatabase);
    if (restoreDatabase.prepare("PRAGMA foreign_key_check").all().length > 0) {
      throw new DatabaseBackupError();
    }

    const importedTables = Object.fromEntries(
      (Object.keys(backupTables) as BackupTable[]).map((table) => {
        const columns = backupTables[table];
        const rows = restoreDatabase
          .prepare(`SELECT ${columns.join(", ")} FROM ${table}`)
          .all() as BackupRow[];
        return [table, rows];
      }),
    ) as Record<BackupTable, BackupRow[]>;
    validateBackupRows(importedTables);
    return importedTables;
  } catch (error) {
    if (error instanceof DatabaseBackupError) throw error;
    console.error("Não foi possível validar o backup do banco.", error);
    throw new DatabaseBackupError();
  } finally {
    restoreDatabase.close();
  }
}

function integer(value: SqliteValue, minimum = 0): number | null {
  if (typeof value !== "number" && typeof value !== "bigint") return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : null;
}

function validateBackupRows(tables: Record<BackupTable, BackupRow[]>): void {
  const orderIds = new Set<string>();
  const orderNumbers = new Set<string>();
  const subtotals = new Map<string, number>();

  for (const row of tables.orders) {
    const id = integer(row.id, 1);
    const subtotal = integer(row.subtotal_cents);
    const discount = integer(row.discount_cents);
    const deliveryFee = integer(row.delivery_fee_cents);
    const total = integer(row.total_cents);
    const orderNumber = row.order_number;
    const method = row.delivery_method;
    const payment = row.payment;
    const status = row.status;
    if (
      id === null ||
      typeof orderNumber !== "string" ||
      !/^VM-[A-F0-9]{10}$/.test(orderNumber) ||
      typeof row.customer_name !== "string" ||
      !row.customer_name.trim() ||
      typeof row.customer_phone !== "string" ||
      !row.customer_phone.trim() ||
      typeof row.street !== "string" ||
      typeof row.street_number !== "string" ||
      typeof row.neighborhood !== "string" ||
      typeof row.address_complement !== "string" ||
      !["delivery", "pickup"].includes(String(method)) ||
      !["similar", "contact", "remove"].includes(String(row.substitution_preference)) ||
      !["pix", "cartao", "dinheiro"].includes(String(payment)) ||
      !["novo", "separando", "saiu_para_entrega", "entregue", "cancelado"].includes(
        String(status),
      ) ||
      subtotal === null ||
      discount === null ||
      deliveryFee === null ||
      total === null ||
      discount > subtotal ||
      (method === "pickup" && deliveryFee !== 0) ||
      total !== subtotal - discount + deliveryFee ||
      typeof row.created_at !== "string" ||
      !Number.isFinite(Date.parse(row.created_at)) ||
      orderIds.has(String(id)) ||
      orderNumbers.has(orderNumber)
    ) {
      throw new DatabaseBackupError();
    }

    const cashMode = row.cash_change_mode;
    const cashAmount = row.cash_amount_cents;
    if (
      payment === "dinheiro"
        ? cashMode === "none"
          ? cashAmount !== null
          : cashMode !== "change" || integer(cashAmount) === null || Number(cashAmount) < total
        : cashMode !== null || cashAmount !== null
    ) {
      throw new DatabaseBackupError();
    }

    orderIds.add(String(id));
    orderNumbers.add(orderNumber);
    subtotals.set(String(id), 0);
  }

  for (const row of tables.order_items) {
    const orderId = String(row.order_id);
    const quantity = integer(row.quantity, 1);
    const unitPrice = integer(row.unit_price_cents);
    const lineTotal = integer(row.line_total_cents);
    if (
      !orderIds.has(orderId) ||
      typeof row.product_id !== "string" ||
      !row.product_id ||
      typeof row.product_name !== "string" ||
      !row.product_name.trim() ||
      typeof row.unit !== "string" ||
      !row.unit ||
      ![0, 1].includes(Number(row.sold_by_weight)) ||
      quantity === null ||
      unitPrice === null ||
      lineTotal === null ||
      (Number(row.sold_by_weight) === 1
        ? row.unit !== "kg" ||
          quantity % 100 !== 0 ||
          Math.round((unitPrice * quantity) / 1000) !== lineTotal
        : unitPrice * quantity !== lineTotal)
    ) {
      throw new DatabaseBackupError();
    }
    subtotals.set(orderId, (subtotals.get(orderId) ?? 0) + lineTotal);
  }

  const expectedSubtotals = new Map(
    tables.orders.map((row) => [String(row.id), integer(row.subtotal_cents) ?? -1]),
  );
  for (const [orderId, subtotal] of subtotals) {
    if (subtotal !== expectedSubtotals.get(orderId)) throw new DatabaseBackupError();
  }

  for (const row of tables.products) {
    if (
      typeof row.id !== "string" ||
      !row.id ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      integer(row.price_cents) === null ||
      (row.promo_price_cents !== null && integer(row.promo_price_cents) === null) ||
      typeof row.category !== "string" ||
      typeof row.unit !== "string" ||
      (row.stock !== null && integer(row.stock) === null) ||
      integer(row.low_stock_threshold) === null ||
      ![0, 1].includes(Number(row.sold_by_weight)) ||
      ![0, 1].includes(Number(row.active))
    ) {
      throw new DatabaseBackupError();
    }
  }

  if (tables.store_settings.length > 1) throw new DatabaseBackupError();
  for (const row of tables.store_settings) {
    if (
      Number(row.id) !== 1 ||
      typeof row.phone !== "string" ||
      integer(row.delivery_fee_cents) === null ||
      typeof row.opening_hours !== "string" ||
      ![0, 1].includes(Number(row.hours_configured))
    ) {
      throw new DatabaseBackupError();
    }
    let hours: unknown;
    try {
      hours = JSON.parse(row.opening_hours);
    } catch {
      throw new DatabaseBackupError();
    }
    if (typeof hours !== "object" || hours === null || Array.isArray(hours)) {
      throw new DatabaseBackupError();
    }
  }
}

async function importBackup(
  db: SqlDatabase,
  tables: Record<BackupTable, BackupRow[]>,
): Promise<void> {
  await db.transaction(async (transaction) => {
    for (const table of [
      "order_items",
      "orders",
      "products",
      "coupons",
      "banners",
      "store_settings",
      "admin_push_subscriptions",
    ] as const) {
      await transaction.query(`DELETE FROM ${table}`);
    }

    for (const table of Object.keys(backupTables) as BackupTable[]) {
      const columns = backupTables[table];
      const rows = tables[table];
      const batchSize = 50;
      for (let offset = 0; offset < rows.length; offset += batchSize) {
        const values: SqliteValue[] = [];
        const records = rows.slice(offset, offset + batchSize).map((row) => {
          const placeholders = columns.map((column) => {
            values.push(row[column]);
            return `$${values.length}`;
          });
          return `(${placeholders.join(", ")})`;
        });
        await transaction.query(
          `INSERT INTO ${table} (${columns.join(", ")}) VALUES ${records.join(", ")}`,
          values,
        );
      }
    }

    if (db.dialect === "postgres") {
      await transaction.query(
        "SELECT setval(pg_get_serial_sequence('orders', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM orders",
      );
      await transaction.query(
        "SELECT setval(pg_get_serial_sequence('order_items', 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM order_items",
      );
    }
  });
}

async function importBackupOrders(
  db: SqlDatabase,
  tables: Record<BackupTable, BackupRow[]>,
): Promise<void> {
  await db.transaction(async (transaction) => {
    const sourceToTargetOrderIds = new Map<string, number | string>();
    const orderColumns = backupTables.orders.filter((column) => column !== "id");
    const orderPlaceholders = orderColumns.map((_, index) => `$${index + 1}`).join(", ");

    for (const order of tables.orders) {
      const result = await transaction.query<{ id: number | string }>(
        `INSERT INTO orders (${orderColumns.join(", ")})
         VALUES (${orderPlaceholders})
         ON CONFLICT(order_number) DO NOTHING
         RETURNING id`,
        orderColumns.map((column) => order[column]),
      );
      const targetId = result.rows[0]?.id;
      if (targetId !== undefined) sourceToTargetOrderIds.set(String(order.id), targetId);
    }

    for (const item of tables.order_items) {
      const targetOrderId = sourceToTargetOrderIds.get(String(item.order_id));
      if (targetOrderId === undefined) continue;
      const columns = backupTables.order_items.filter((column) => column !== "id");
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
      await transaction.query(
        `INSERT INTO order_items (${columns.join(", ")}) VALUES (${placeholders})`,
        columns.map((column) => (column === "order_id" ? targetOrderId : item[column])),
      );
    }
  });
}

export async function restoreDatabaseBackup(contentBase64: string): Promise<void> {
  await importBackupFile(contentBase64, importBackup);
}

export async function importOrdersFromBackup(contentBase64: string): Promise<void> {
  await importBackupFile(contentBase64, importBackupOrders);
}

async function importBackupFile(
  contentBase64: string,
  importer: (db: SqlDatabase, tables: Record<BackupTable, BackupRow[]>) => Promise<void>,
): Promise<void> {
  const contents = decodeBackup(contentBase64);
  const restorePath = join(tmpdir(), `verdemar-restore-${randomUUID()}.sqlite`);
  try {
    await writeFile(restorePath, contents, { flag: "wx" });
    const tables = readBackupTables(restorePath);
    await importer(getDatabase(), tables);
  } finally {
    await rm(restorePath, { force: true });
    await rm(`${restorePath}-wal`, { force: true });
    await rm(`${restorePath}-shm`, { force: true });
  }
}
