import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";

const pushKeyPair = createECDH("prime256v1");
pushKeyPair.generateKeys();
const serializedPushSubscription = {
  endpoint: "https://127.0.0.1:1/subscriptions/e2e",
  keys: {
    p256dh: pushKeyPair.getPublicKey("base64url", "uncompressed"),
    auth: randomBytes(16).toString("base64url"),
  },
};

async function addProductAndOpenCheckout(
  page: import("@playwright/test").Page,
  couponCode?: string,
) {
  await page.goto("/");
  await page.getByRole("link", { name: "Refrigerante E2E" }).first().click();
  await page.getByRole("button", { name: /Colocar na cesta/ }).click();
  await page.getByRole("button", { name: /Abrir cesta/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Refrigerante E2E");
  await page.getByRole("button", { name: "Confirmar compra" }).click();
  await expect(page).toHaveURL(/\/carrinho$/);
  await expect(page.getByPlaceholder("Código do cupom")).toBeVisible();
  if (couponCode) {
    await page.getByPlaceholder("Código do cupom").fill(couponCode);
    await page.getByRole("button", { name: "Usar no pedido" }).click();
    await expect(page.getByText(`Cupom ${couponCode} aplicado.`)).toBeVisible();
  }
  await page.getByRole("link", { name: /Continuar/ }).click();
  await expect(page).toHaveURL(/\/checkout$/);
}

async function fillCheckout(page: import("@playwright/test").Page) {
  await page.getByLabel("Nome completo").fill("Cliente de Teste");
  await page.getByLabel("WhatsApp").fill("11999990000");
  await page.getByLabel("Rua").fill("Rua de Teste");
  await page.getByLabel("Número").fill("10");
  await page.getByLabel("Bairro").fill("Centro");
  await page.getByLabel("Confirmo que meu nome, telefone e endereço estão corretos.").check();
}

function getWhatsAppMessage(url: string) {
  return new URL(url).searchParams.get("text")?.replace(/\u00a0/g, " ") ?? "";
}

const desktopBannerDataUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkacAAAAASUVORK5CYII=";
const mobileBannerDataUrl =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

async function loginAsAdmin(page: import("@playwright/test").Page) {
  await page.goto("/painel");
  await page.waitForLoadState("networkidle");
  const pin = page.getByLabel("PIN");
  await pin.click();
  await pin.pressSequentially("654321", { delay: 30 });
  await page.getByRole("button", { name: "Entrar no painel" }).click();
  await expect(page.getByRole("heading", { name: "Produtos", exact: true })).toBeVisible();
}

test("cesta do produto permanece no modal e no checkout", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Refrigerante E2E" }).first().click();
  await page.getByRole("button", { name: /Colocar na cesta/ }).click();
  await page.getByRole("button", { name: /Abrir cesta/ }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Refrigerante E2E");
  await dialog.getByRole("button", { name: "Aumentar Refrigerante E2E" }).click();
  await expect(dialog).toContainText("R$ 10,50");
  await dialog.getByRole("button", { name: "Confirmar compra" }).click();

  await expect(page).toHaveURL(/\/carrinho$/);
  await expect(page.getByPlaceholder("Código do cupom")).toBeVisible();
  await page.getByRole("link", { name: /Continuar/ }).click();
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByText(/2x Refrigerante E2E/)).toBeVisible();
  await expect(page.getByText("R$ 10,50").first()).toBeVisible();
});

test("tentativas incorretas de PIN não impedem o dono de entrar com o PIN correto", async ({
  page,
}) => {
  await page.goto("/painel");
  await page.waitForLoadState("networkidle");
  const pin = page.getByLabel("PIN");
  const loginButton = page.getByRole("button", { name: "Entrar no painel" });
  await pin.click();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await pin.fill("");
    await pin.pressSequentially("000000", { delay: 10 });
    await expect(loginButton).toBeEnabled();
    await loginButton.click();
    await expect(page.getByRole("alert")).toContainText(
      attempt === 4 ? "Muitas tentativas" : "PIN incorreto",
    );
    await expect(loginButton).toBeEnabled();
  }
  await pin.fill("");
  await pin.pressSequentially("654321", { delay: 10 });
  await expect(loginButton).toBeEnabled();
  await loginButton.click();
  await expect(page.getByRole("heading", { name: "Produtos", exact: true })).toBeVisible();
});

test("painel de produtos e menu cabem na tela do celular e a busca filtra a lista", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAsAdmin(page);
  await expect(page.getByRole("heading", { name: "Refrigerante E2E", level: 3 })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);

  await page.getByLabel("Buscar produto").fill("Pão");
  await expect(page.getByRole("heading", { name: "Pão E2E", level: 3 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Refrigerante E2E", level: 3 })).toHaveCount(0);
});

test("site agrupa os dias úteis e mantém sábado e domingo separados", async ({ page }) => {
  await page.goto("/");
  const schedule = page.getByRole("heading", { name: "Horários" }).locator("..").locator("p");

  await expect(schedule.getByText("Segunda a sexta 09:00–18:00")).toBeVisible();
  await expect(schedule.getByText("Sábado 09:00–18:00")).toBeVisible();
  await expect(schedule.getByText("Domingo 09:00–18:00")).toBeVisible();
  await expect(schedule.locator("span")).toHaveCount(3);
});

test("cliente escolhe entre baixar a imagem ou abrir o WhatsApp com texto", async ({ page }) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);

  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  await expect(page.getByRole("heading", { name: "Pedido registrado com sucesso!" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Voltar ao site" })).toBeVisible();
  const receipt = page.getByRole("img", { name: /Comprovante do pedido/ });
  await expect(receipt).toBeVisible();
  await expect
    .poll(() => receipt.evaluate((image) => (image as HTMLImageElement).naturalWidth))
    .toBe(768);
  await expect
    .poll(() => receipt.evaluate((image) => (image as HTMLImageElement).naturalHeight))
    .toBeGreaterThan(1_000);
  await expect(page.getByRole("link", { name: /Baixar imagem para anexar/ })).toHaveAttribute(
    "download",
    /^pedido-VM-.*\.png$/,
  );
  const whatsappLink = page.getByRole("link", { name: "Abrir WhatsApp com texto do pedido" });
  await expect(whatsappLink).toHaveAttribute("href", /^https:\/\/wa\.me\/5515551234567/);
  const message = getWhatsAppMessage((await whatsappLink.getAttribute("href")) ?? "");
  expect(message).toMatch(/^\*NOVO PEDIDO - VERDEMAR\*\nPedido VM-/);
  expect(message).toContain("*ITENS*\n1x Refrigerante E2E — R$ 5,25");
  expect(message).toContain("Subtotal: R$ 5,25");
  expect(message).toContain("*TOTAL: R$ 5,25*");
  expect(message).toContain("*ENTREGA*\nCliente de Teste\nRua de Teste, 10 - Centro");
  expect(message).toContain("*PAGAMENTO*\nPix");
  expect(message).not.toContain("Cupom");
});

test("mensagem do WhatsApp informa o cupom e o desconto usados", async ({ page }) => {
  await addProductAndOpenCheckout(page, "E2E10");
  await fillCheckout(page);

  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  const whatsappHref = await page
    .getByRole("link", { name: "Abrir WhatsApp com texto do pedido" })
    .getAttribute("href");
  const message = getWhatsAppMessage(whatsappHref ?? "");

  expect(message).toContain("Subtotal: R$ 5,25");
  expect(message).toContain("Cupom E2E10: -R$ 0,52");
  expect(message).toContain("*TOTAL: R$ 4,73*");
  expect(message).toContain("*PAGAMENTO*\nPix");
});

test("checkout aplica máscara e valida telefone com DDD antes de registrar pedido", async ({
  page,
}) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  const phone = page.getByLabel("WhatsApp");
  await expect(phone).toHaveValue("(11) 99999-0000");
  await phone.fill("123");
  await page.getByLabel("Confirmo que meu nome, telefone e endereço estão corretos.").check();
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page.getByRole("alert")).toContainText("telefone celular ou fixo válido");
  await expect(page).toHaveURL(/\/checkout$/);
});

test("taxa configurada entra no total da entrega, mas não na retirada", async ({ page }) => {
  await loginAsAdmin(page);
  await page.getByRole("link", { name: "Configurações" }).first().click();
  await page.getByLabel("Taxa de entrega (R$)").fill("7.50");
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByRole("status")).toContainText("Configurações salvas.");

  await addProductAndOpenCheckout(page);
  await expect(page.getByText("Taxa de entrega: R$ 7,50")).toBeVisible();
  await fillCheckout(page);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  const deliveryMessage = getWhatsAppMessage(
    (await page
      .getByRole("link", { name: "Abrir WhatsApp com texto do pedido" })
      .getAttribute("href")) ?? "",
  );
  expect(deliveryMessage).toContain("Taxa de entrega: R$ 7,50");
  expect(deliveryMessage).toContain("*TOTAL: R$ 12,75*");
  await expect(page.getByText("Taxa de entrega").first()).toBeVisible();

  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Buscar na loja" }).click();
  await page.getByLabel("Confirmo que meu nome, telefone e endereço estão corretos.").check();
  await expect(page.getByText(/Taxa de entrega/)).toHaveCount(0);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  const pickupMessage = getWhatsAppMessage(
    (await page
      .getByRole("link", { name: "Abrir WhatsApp com texto do pedido" })
      .getAttribute("href")) ?? "",
  );
  expect(pickupMessage).not.toContain("Taxa de entrega");
  expect(pickupMessage).toContain("*TOTAL: R$ 5,25*");

  await page.goto("/painel");
  await page.getByRole("link", { name: "Configurações" }).first().click();
  await page.getByLabel("Taxa de entrega (R$)").fill("0");
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByRole("status")).toContainText("Configurações salvas.");
});

test("avisa se a loja está fechada e bloqueia pedidos sem dias abertos", async ({ page }) => {
  await loginAsAdmin(page);
  await page.getByRole("link", { name: "Configurações" }).first().click();
  const openDayCheckboxes = page.getByLabel("Aberto");
  await expect(openDayCheckboxes).toHaveCount(7);
  for (let index = 0; index < 7; index += 1) await openDayCheckboxes.nth(index).uncheck();

  const weekdayIndex: Record<string, number> = {
    Monday: 0,
    Tuesday: 1,
    Wednesday: 2,
    Thursday: 3,
    Friday: 4,
    Saturday: 5,
    Sunday: 6,
  };
  const today = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    timeZone: "America/Sao_Paulo",
  }).format(new Date());
  await openDayCheckboxes.nth((weekdayIndex[today] + 1) % 7).check();
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByRole("status")).toContainText("Configurações salvas.");

  await addProductAndOpenCheckout(page);
  await expect(page.getByText("A loja está fechada agora.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Confirmar pedido/ })).toBeEnabled();

  await page.goto("/painel?view=settings");
  await expect(page.getByRole("heading", { name: "Configurações" })).toBeVisible();
  const closedDays = page.getByLabel("Aberto");
  for (let index = 0; index < 7; index += 1) await closedDays.nth(index).uncheck();
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByRole("status")).toContainText("Configurações salvas.");

  await page.goto("/checkout");
  await expect(page.getByRole("alert")).toContainText("não tem nenhum dia com atendimento");
  await expect(page.getByRole("button", { name: /Confirmar pedido/ })).toBeDisabled();

  await page.goto("/painel?view=settings");
  const restoreDays = page.getByLabel("Aberto");
  for (let index = 0; index < 7; index += 1) await restoreDays.nth(index).check();
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByRole("status")).toContainText("Configurações salvas.");
});

test("cupom de categoria desconta apenas os produtos elegíveis", async ({ page, browser }) => {
  await addProductAndOpenCheckout(page, "E2EBEBIDAS");
  await expect(page.getByText("Desconto E2EBEBIDAS")).toBeVisible();
  await expect(page.getByText("R$ 4,73").first()).toBeVisible();

  const isolatedContext = await browser.newContext();
  const breadPage = await isolatedContext.newPage();
  try {
    await breadPage.goto("/");
    await breadPage.getByRole("link", { name: "Pão E2E" }).first().click();
    await breadPage.getByRole("button", { name: /Colocar na cesta/ }).click();
    await breadPage.getByRole("button", { name: /Abrir cesta/ }).click();
    await breadPage.getByRole("button", { name: "Confirmar compra" }).click();
    await expect(breadPage).toHaveURL(/\/carrinho$/);
    await breadPage.getByPlaceholder("Código do cupom").fill("E2EBEBIDAS");
    await breadPage.getByRole("button", { name: "Usar no pedido" }).click();
    await expect(
      breadPage.getByText("O cupom não se aplica aos produtos desta cesta."),
    ).toBeVisible();
  } finally {
    await isolatedContext.close();
  }
});

test("pedido para retirada informa troco no WhatsApp sem endereço", async ({ page }) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Buscar na loja" }).click();
  await page.getByRole("button", { name: "Dinheiro" }).click();
  await page.getByRole("button", { name: "Preciso de troco", exact: true }).click();
  await page.getByLabel("Confirmo que meu nome, telefone e endereço estão corretos.").check();
  await page.getByLabel("Troco para quanto?").fill("100");

  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  const whatsappHref = await page
    .getByRole("link", { name: "Abrir WhatsApp com texto do pedido" })
    .getAttribute("href");
  const message = getWhatsAppMessage(whatsappHref ?? "");
  await expect(page.getByRole("heading", { name: "Pedido registrado com sucesso!" })).toBeVisible();
  await expect(page.getByText("Retirada na loja").first()).toBeVisible();
  expect(message).toContain("*ENTREGA*\nCliente de Teste\nRetirada na loja");
  expect(message).not.toContain("Rua de Teste");
  expect(message).toContain("Troco para R$ 100,00 (levar R$ 94,75)");

  const adminPage = await page.context().newPage();
  await loginAsAdmin(adminPage);
  await adminPage.getByRole("link", { name: "Pedidos", exact: true }).click();
  const orderNumber = message.match(/Pedido (VM-[A-F0-9]{10})/)?.[1];
  if (!orderNumber) throw new Error("O número do pedido não foi localizado na mensagem.");
  await expect(
    adminPage.getByLabel(`Situação do pedido ${orderNumber}`).getByRole("option", {
      name: "Saiu para entrega",
    }),
  ).toBeDisabled();
});

test("pedido em dinheiro sem necessidade de troco pode ser confirmado", async ({ page }) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Dinheiro" }).click();
  await page.getByRole("button", { name: "Não preciso de troco" }).click();
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();

  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  const whatsappHref = await page
    .getByRole("link", { name: "Abrir WhatsApp com texto do pedido" })
    .getAttribute("href");
  const message = getWhatsAppMessage(whatsappHref ?? "");
  await expect(page.getByRole("heading", { name: "Pedido registrado com sucesso!" })).toBeVisible();
  expect(message).toContain("*PAGAMENTO*\nDinheiro\nSem troco");
});

test("confirmação mantém os botões de WhatsApp e de retorno ao site", async ({ page }) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();

  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  await expect(page.getByRole("heading", { name: "Pedido registrado com sucesso!" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Abrir WhatsApp com texto do pedido" }),
  ).toHaveAttribute("href", /^https:\/\/wa\.me\/5515551234567/);
  await expect(page.getByRole("link", { name: "Voltar ao site" })).toHaveAttribute("href", "/");
});

test("dashboard agrega vendas e pedidos podem ser filtrados por dia e ano", async ({ page }) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);

  const adminPage = await page.context().newPage();
  await loginAsAdmin(adminPage);
  await expect(adminPage.getByRole("img", { name: "Verdemar" })).toHaveAttribute(
    "src",
    "/logo-verdemar.png",
  );
  await adminPage.getByRole("link", { name: "Dashboard", exact: true }).click();
  await expect(adminPage.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await expect(adminPage.getByText("Faturamento pelo site", { exact: true })).toBeVisible();
  const beverages = adminPage
    .getByRole("heading", { name: "Bebidas" })
    .locator("xpath=ancestor::article[1]");
  await expect(beverages.getByText("Refrigerante E2E")).toBeVisible();
  await expect(beverages.getByText(/\d+ vendidos/)).toBeVisible();

  await adminPage.getByRole("button", { name: "Semanal" }).click();
  await expect(adminPage.getByRole("heading", { name: "Por semana" })).toBeVisible();
  await adminPage.getByRole("button", { name: "Mensal" }).click();
  await expect(adminPage.getByRole("heading", { name: "Por mês" })).toBeVisible();
  await expect(adminPage.getByLabel("Selecionar mês")).toBeVisible();

  await adminPage.getByRole("link", { name: "Pedidos", exact: true }).click();
  await adminPage.getByLabel("Filtrar pedidos por período").selectOption("year");
  await expect(adminPage.getByText("Cliente de Teste").first()).toBeVisible();
  await adminPage.getByLabel("Filtrar pedidos por período").selectOption("month");
  await expect(adminPage.getByLabel("Escolher mês dos pedidos")).toBeVisible();
  await expect(adminPage.getByText("Cliente de Teste").first()).toBeVisible();
  await adminPage.getByLabel("Filtrar pedidos por período").selectOption("day");
  await expect(adminPage.getByLabel("Escolher dia dos pedidos")).toBeVisible();
  await expect(adminPage.getByText("Cliente de Teste").first()).toBeVisible();
});

test("permite ativar avisos push no dispositivo do administrador", async ({ page }) => {
  await page.addInitScript((savedSubscription) => {
    const subscription = {
      endpoint: savedSubscription.endpoint,
      toJSON: () => savedSubscription,
      unsubscribe: async () => true,
    };
    const registration = {
      pushManager: {
        getSubscription: async () => null,
        subscribe: async () => subscription,
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        getRegistration: async () => registration,
        register: async () => registration,
      },
    });
    Object.defineProperty(window, "PushManager", { configurable: true, value: class {} });
    Object.defineProperty(window, "Notification", {
      configurable: true,
      value: class {
        static permission = "granted";
        static requestPermission = async () => "granted";
      },
    });
  }, serializedPushSubscription);

  await loginAsAdmin(page);
  await page.getByRole("link", { name: "Configurações" }).first().click();
  await page.getByRole("button", { name: "Ativar avisos neste dispositivo" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Avisos de novos pedidos ativados neste dispositivo.",
  );

  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
});

test("painel salva banners para PC e celular e a loja seleciona pela tela", async ({ page }) => {
  await loginAsAdmin(page);
  await page.getByRole("link", { name: "Banners e cupons" }).first().click();
  await page.getByLabel("Título").fill("Banner responsivo E2E");
  await page.getByPlaceholder("/produtos").fill("/produtos");
  await page.getByLabel("Imagem do banner para PC").setInputFiles({
    name: "banner-pc.png",
    mimeType: "image/png",
    buffer: Buffer.from(desktopBannerDataUrl.split(",")[1], "base64"),
  });
  await page.getByLabel("Imagem do banner para celular").setInputFiles({
    name: "banner-celular.png",
    mimeType: "image/png",
    buffer: Buffer.from(mobileBannerDataUrl.split(",")[1], "base64"),
  });
  await page.getByRole("button", { name: "Cadastrar banner" }).click();
  await expect(page.getByRole("status")).toContainText("Banner cadastrado.");

  await page.getByLabel("Título").fill("Segundo banner E2E");
  await page.getByPlaceholder("/produtos").fill("/produtos");
  await page.getByLabel("Imagem do banner para PC").setInputFiles({
    name: "banner-pc-2.png",
    mimeType: "image/png",
    buffer: Buffer.from(desktopBannerDataUrl.split(",")[1], "base64"),
  });
  await page.getByLabel("Imagem do banner para celular").setInputFiles({
    name: "banner-celular-2.png",
    mimeType: "image/png",
    buffer: Buffer.from(mobileBannerDataUrl.split(",")[1], "base64"),
  });
  await page.getByRole("button", { name: "Cadastrar banner" }).click();
  await expect(page.getByRole("status")).toContainText("Banner cadastrado.");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const carousel = page.getByRole("region", { name: "Carrossel de banners" });
  const secondBannerDot = page.getByRole("button", { name: "Exibir banner 2" });
  await expect(secondBannerDot).toBeVisible();
  await secondBannerDot.click();
  await expect(page.getByRole("link", { name: "Segundo banner E2E" })).toBeVisible();
  await page.getByRole("button", { name: "Exibir banner 1" }).click();
  const banner = page.getByRole("link", { name: "Banner responsivo E2E" });
  const image = banner.locator("img");
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).currentSrc))
    .toBe(mobileBannerDataUrl);

  await page.mouse.move(0, 0);
  await carousel.evaluate((element) => {
    const touch = new Touch({
      identifier: 1,
      target: element,
      clientX: 300,
      clientY: 200,
    });
    element.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, changedTouches: [touch], touches: [touch] }),
    );
  });
  await page.waitForTimeout(6_200);
  await expect(page.getByRole("link", { name: "Banner responsivo E2E" })).toBeVisible();
  await carousel.evaluate((element) => {
    const touch = new Touch({
      identifier: 1,
      target: element,
      clientX: 300,
      clientY: 200,
    });
    element.dispatchEvent(
      new TouchEvent("touchend", { bubbles: true, changedTouches: [touch], touches: [] }),
    );
  });
  await page.waitForTimeout(6_200);
  await expect(page.getByRole("link", { name: "Segundo banner E2E" })).toBeVisible();
  await carousel.evaluate((element) => {
    const start = new Touch({
      identifier: 2,
      target: element,
      clientX: 300,
      clientY: 200,
    });
    const end = new Touch({
      identifier: 2,
      target: element,
      clientX: 100,
      clientY: 200,
    });
    element.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, changedTouches: [start], touches: [start] }),
    );
    element.dispatchEvent(
      new TouchEvent("touchend", { bubbles: true, changedTouches: [end], touches: [] }),
    );
  });
  await expect(page.getByRole("link", { name: "Banner responsivo E2E" })).toBeVisible();

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).currentSrc))
    .toBe(desktopBannerDataUrl);
});

test("explica que notificações push exigem uma origem segura", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "isSecureContext", { configurable: true, value: false });
  });
  await loginAsAdmin(page);
  await page.getByRole("link", { name: "Configurações" }).first().click();

  await expect(page.getByRole("status")).toContainText(
    "Notificações push exigem HTTPS ou localhost",
  );
  await expect(page.getByRole("button", { name: /Ativar avisos neste dispositivo/ })).toHaveCount(
    0,
  );
});

test("backup SQLite diferencia restauração integral de importação de pedidos", async ({ page }) => {
  await addProductAndOpenCheckout(page);
  await fillCheckout(page);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);

  await loginAsAdmin(page);
  await page.getByRole("link", { name: "Configurações" }).first().click();

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Baixar backup do banco" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^verdemar-backup-.*\.sqlite$/);

  const backupPath = await download.path();
  if (!backupPath) throw new Error("O navegador não disponibilizou o arquivo do backup.");
  const restorePath = join(tmpdir(), `verdemar-restore-${randomUUID()}.sqlite`);
  const backupDb = new DatabaseSync(backupPath, { readOnly: true });
  let restoredDb: DatabaseSync | undefined;
  let backupOrderCount = 0;
  try {
    await backup(backupDb, restorePath);
    restoredDb = new DatabaseSync(restorePath, { readOnly: true });
    const product = restoredDb
      .prepare("SELECT name FROM products WHERE id = ?")
      .get("test-drink") as { name: string } | undefined;
    expect(product?.name).toBe("Refrigerante E2E");
    const tables = restoredDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
      .get();
    expect(tables).toBeTruthy();
    backupOrderCount = (
      backupDb.prepare("SELECT COUNT(*) AS count FROM orders").get() as { count: number }
    ).count;
  } finally {
    restoredDb?.close();
    backupDb.close();
    rmSync(restorePath, { force: true });
  }

  const liveDatabase = new DatabaseSync(resolve("data", "e2e.sqlite"));
  liveDatabase
    .prepare("UPDATE products SET name = ? WHERE id = ?")
    .run("Produto alterado após backup", "test-drink");
  liveDatabase.exec("DELETE FROM order_items; DELETE FROM orders;");
  liveDatabase.close();

  await page.getByLabel("Arquivo de backup do banco").setInputFiles({
    name: download.suggestedFilename(),
    mimeType: "application/vnd.sqlite3",
    buffer: readFileSync(backupPath),
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Importar apenas pedidos" }).click();
  await expect(page.getByRole("status")).toContainText("Pedidos importados.");

  const importedDatabase = new DatabaseSync(resolve("data", "e2e.sqlite"), { readOnly: true });
  try {
    const product = importedDatabase
      .prepare("SELECT name FROM products WHERE id = ?")
      .get("test-drink") as { name: string } | undefined;
    expect(product?.name).toBe("Produto alterado após backup");
    const importedOrders = importedDatabase
      .prepare("SELECT COUNT(*) AS count FROM orders")
      .get() as { count: number };
    expect(importedOrders.count).toBe(backupOrderCount);
  } finally {
    importedDatabase.close();
  }

  await page.getByLabel("Arquivo de backup do banco").setInputFiles({
    name: download.suggestedFilename(),
    mimeType: "application/vnd.sqlite3",
    buffer: readFileSync(backupPath),
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Restaurar backup completo" }).click();
  await expect(page.getByRole("status")).toContainText("Banco restaurado.");

  const restoredDatabase = new DatabaseSync(resolve("data", "e2e.sqlite"), { readOnly: true });
  try {
    const product = restoredDatabase
      .prepare("SELECT name FROM products WHERE id = ?")
      .get("test-drink") as { name: string } | undefined;
    expect(product?.name).toBe("Refrigerante E2E");
  } finally {
    restoredDatabase.close();
  }

  await page.getByLabel("Arquivo de backup do banco").setInputFiles({
    name: "backup-invalido.sqlite",
    mimeType: "application/vnd.sqlite3",
    buffer: Buffer.from("not a SQLite database"),
  });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Restaurar backup completo" }).click();
  await expect(page.getByRole("alert")).toContainText("não é um backup do sistema válido");

  const unchangedDatabase = new DatabaseSync(resolve("data", "e2e.sqlite"), { readOnly: true });
  try {
    const product = unchangedDatabase
      .prepare("SELECT name FROM products WHERE id = ?")
      .get("test-drink") as { name: string } | undefined;
    expect(product?.name).toBe("Refrigerante E2E");
  } finally {
    unchangedDatabase.close();
  }
});

const xlsxFixture =
  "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";

const xlsxFixtureWithInlineImage =
  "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";

test("importa planilha CSV sem inserir parcialmente quando há duplicatas e sinaliza estoque baixo", async ({
  page,
}) => {
  await loginAsAdmin(page);
  const fileInput = page.getByLabel("Selecionar planilha CSV ou XLSX");
  await fileInput.setInputFiles({
    name: "produtos.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "nome;descricao;preco;categoria;unidade;estoque;limite_estoque_baixo;imagem_url\n" +
        "Banana Planilha E2E;Importado;4,50;frutas;un;3;10;https://images.example.test/banana.png\n",
    ),
  });
  await expect(page.getByText("1 produto(s) importado(s).")).toBeVisible();
  await page.getByLabel("Estoque baixo").check();
  await expect(page.getByRole("row", { name: /Banana Planilha E2E/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Refrigerante E2E/ })).toHaveCount(0);

  await fileInput.setInputFiles({
    name: "duplicados.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "nome;descricao;preco;categoria;unidade;estoque\n" +
        "Banana Planilha E2E;Duplicado;2,00;frutas;un;5\n" +
        "Não importar E2E;Teste;3,00;frutas;un;5\n",
    ),
  });
  await expect(page.getByRole("alert")).toContainText("Nenhum produto foi importado");
  const database = new DatabaseSync(resolve("data", "e2e.sqlite"), { readOnly: true });
  try {
    expect(
      database.prepare("SELECT id FROM products WHERE name = ?").get("Não importar E2E"),
    ).toBeUndefined();
    expect(
      database.prepare("SELECT image_url FROM products WHERE name = ?").get("Banana Planilha E2E"),
    ).toEqual({ image_url: "https://images.example.test/banana.png" });
  } finally {
    database.close();
  }

  await page.goto("/");
  await expect(page.getByText("Aproveite, restam só 3 unidades!")).toBeVisible();
});

test("importa XLSX com índice, data URL e link de imagem", async ({ page }) => {
  await loginAsAdmin(page);
  const fileInput = page.getByLabel("Selecionar planilha CSV ou XLSX");
  await fileInput.setInputFiles({
    name: "produtos.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(xlsxFixtureWithInlineImage, "base64"),
  });
  await expect(page.getByText("1 produto(s) importado(s).")).toBeVisible();

  const database = new DatabaseSync(resolve("data", "e2e.sqlite"), { readOnly: true });
  try {
    expect(
      database
        .prepare("SELECT price_cents, image_url FROM products WHERE name = ?")
        .get("Pera XLSX E2E"),
    ).toEqual({ price_cents: 375, image_url: "data:image/jpeg;base64,/9j/" });
  } finally {
    database.close();
  }

  await fileInput.setInputFiles({
    name: "produtos-link.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(xlsxFixture, "base64"),
  });
  await expect(page.getByRole("alert")).toContainText("produtos duplicados");
});

test("venda por peso usa preço por kg, persiste substituição e permite repetir pedido", async ({
  page,
}) => {
  await loginAsAdmin(page);
  await page.getByRole("button", { name: "Adicionar produto" }).click();
  await page.getByLabel("Nome", { exact: true }).fill("Maçã por peso E2E");
  await page.getByLabel("Preço (R$)").fill("20,00");
  await page.getByLabel("URL da imagem do produto").fill("https://images.example.test/maca.png");
  await expect(page.getByAltText("Prévia do produto")).toHaveAttribute(
    "src",
    "https://images.example.test/maca.png",
  );
  await page
    .getByLabel("Vender por peso (preço por kg; cliente escolhe em incrementos de 100 g)")
    .check();
  await page.getByLabel("Estoque (kg)").fill("2");
  await page.getByRole("button", { name: "Cadastrar produto" }).click();
  await expect(page.getByText("Produto cadastrado.")).toBeVisible();

  await page.goto("/produtos");
  await page.getByRole("link", { name: "Maçã por peso E2E", exact: true }).first().click();
  await expect(page.getByRole("button", { name: /Colocar na cesta · R\$ 2,00/ })).toBeVisible();
  await page.getByRole("button", { name: /Colocar na cesta/ }).click();
  await page.getByRole("button", { name: /Abrir cesta/ }).click();
  const cartDialog = page.getByRole("dialog");
  await cartDialog.getByRole("button", { name: "Aumentar Maçã por peso E2E" }).click();
  await cartDialog.getByRole("button", { name: "Aumentar Maçã por peso E2E" }).click();
  await expect(cartDialog).toContainText("0,3 kg");
  await expect(cartDialog).toContainText("R$ 6,00");
  await cartDialog.getByRole("button", { name: "Confirmar compra" }).click();

  await page.getByRole("link", { name: /Continuar/ }).click();
  await expect(page.getByText(/0,3 kg Maçã por peso E2E/)).toBeVisible();
  await page.getByLabel("Retire o item do pedido").check();
  await fillCheckout(page);
  await page.getByRole("button", { name: /Confirmar pedido/ }).click();
  await expect(page).toHaveURL(/\/pedido-confirmado$/);
  const whatsAppLink = page.getByRole("link", { name: "Abrir WhatsApp com texto do pedido" });
  const whatsappMessage = getWhatsAppMessage((await whatsAppLink.getAttribute("href")) ?? "");
  expect(whatsappMessage).toContain("0,3 kg Maçã por peso E2E");
  expect(whatsappMessage).toContain("Retire o item do pedido");

  await page.goto("/carrinho");
  await page.getByRole("button", { name: "Repetir último pedido" }).click();
  await expect(page.getByText("Maçã por peso E2E")).toBeVisible();
  await expect(page.getByText("R$ 6,00").first()).toBeVisible();

  await page.goto("/painel?view=orders");
  await expect(page.getByRole("link", { name: "(11) 99999-0000" }).first()).toBeVisible();
  const customerWhatsApp = page.getByRole("link", { name: "Avisar cliente" }).first();
  await expect(customerWhatsApp).toHaveAttribute("href", /wa\.me\/5511999990000\?text=/);
  expect(getWhatsAppMessage((await customerWhatsApp.getAttribute("href")) ?? "")).toContain(
    "Cliente de Teste",
  );
});
