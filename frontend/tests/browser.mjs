import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { chromium, devices } from 'playwright';
import { expect } from 'playwright/test';

const root = fileURLToPath(new URL('../../', import.meta.url));
const work = resolve(root, '.work');
await mkdir(work, { recursive: true });
const run = await mkdtemp(resolve(work, 'browser-'));
process.env.TMPDIR = run;
const socket = createServer();
await new Promise((ok, fail) => socket.once('error', fail).listen(0, '127.0.0.1', ok));
const port = socket.address().port;
await new Promise((ok, fail) => socket.close(error => error ? fail(error) : ok()));
const baseURL = `http://127.0.0.1:${port}`;
const demo = spawn(resolve(root, 'bin/g-sign'), ['--demo'], {
  cwd: root, stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, G_SIGN_ADDR: `127.0.0.1:${port}`, G_SIGN_DATA_DIR: run },
});
const stopped = new Promise(ok => demo.once('close', ok));
demo.on('error', error => console.error(error.message));

const screenshots = process.env.G_SIGN_SCREENSHOTS && resolve(root, process.env.G_SIGN_SCREENSHOTS);
const failures = [];
const stages = [];
let stageName = 'запуск';
let todayIso = '';
const TG_INIT_DATA = 'browser-test-init-data';
const telegramStub = `
  window.Telegram = { WebApp: {
    initData: '${TG_INIT_DATA}', colorScheme: 'light',
    safeAreaInset: { top: 12, bottom: 8, left: 0, right: 0 },
    contentSafeAreaInset: { top: 6, bottom: 2, left: 0, right: 0 },
    ready() { document.documentElement.dataset.telegramReady = 'true'; },
    expand() { document.documentElement.dataset.telegramExpanded = 'true'; },
    isVersionAtLeast() { return true; }, disableVerticalSwipes() {},
    onEvent() {}, offEvent() {}, setHeaderColor() {}, setBackgroundColor() {}, setBottomBarColor() {},
  }};
`;

function stage(name) {
  stageName = name;
  stages.push(name);
  console.log(`\n── ${name}`);
}

function monitor(page) {
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) failures.push(`console ${message.type()}: ${message.text()}`);
  });
  page.on('requestfailed', request => {
    const error = request.failure()?.errorText ?? 'unknown';
    // Only genuinely external/aborted requests are tolerated; everything else is our app/API.
    if (error === 'net::ERR_ABORTED') return;
    if (error === 'net::ERR_SOCKET_NOT_CONNECTED' && /telegram\.org\/js\/telegram-web-app\.js/.test(request.url())) return;
    failures.push(`${request.method()} ${request.url()}: ${error}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) failures.push(`${response.status()} ${response.url()}`);
  });
}

async function openPage(browser, options, { telegram = false } = {}) {
  const context = await browser.newContext({ baseURL, ...options });
  // Keep the demo deterministic and offline. The mobile run receives a synthetic Telegram bridge.
  await context.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({
    contentType: 'application/javascript', body: telegram ? telegramStub : '',
  }));
  await context.route('https://tile.openstreetmap.org/**', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64'),
  }));
  const page = await context.newPage();
  monitor(page);
  const firstDashboard = page.waitForRequest(request => request.url().includes('/api/dashboard?'));
  await page.goto('/');
  assert.equal((await firstDashboard).headers()['x-telegram-init-data'], telegram ? TG_INIT_DATA : '');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('[data-widget="steps"]')).toBeVisible();
  return page;
}

async function axe(page, screen) {
  await expect(page.locator('.page-content')).toHaveCSS('opacity', '1');
  for (const modal of await page.getByRole('dialog').all()) await expect(modal).toHaveCSS('opacity', '1');
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  assert.deepEqual(violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), [], `axe: ${screen}`);
}

async function capture(page, name) {
  if (!screenshots) return;
  await page.screenshot({ path: resolve(screenshots, `${name}.png`), animations: 'disabled', fullPage: name.includes('profile') });
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const nav = (page, name) => page.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name, exact: true });

/** The theme is forced dark regardless of Telegram's colorScheme. Read actual computed surfaces. */
async function assertGlass(locator) {
  const glass = await locator.evaluate(element => {
    const css = getComputedStyle(element);
    return [css.backgroundImage, css.backgroundColor, css.backdropFilter];
  });
  assert.equal(glass[0], 'none');
  assert.match(glass[1], /rgba\(.*?, 0\.0\d+\)/);
  assert.match(glass[2], /blur/);
}

async function assertExpandedChart(page, section) {
  const frame = section.locator('..');
  await frame.getByRole('button', { name: 'Развернуть график' }).click();
  const screen = page.locator('.chart-screen');
  await expect(screen).toBeVisible();
  const plot = screen.locator('.chart-plot, .bar-chart');
  await expect(plot).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect.poll(async () => (await plot.locator('canvas').first().boundingBox())?.height ?? 0)
    .toBeGreaterThan(page.viewportSize().height * .5);
  const label = screen.getByTestId('chart-range-label');
  const initial = await label.innerText();
  await plot.evaluate(node => {
    const box = node.getBoundingClientRect();
    node.dispatchEvent(new WheelEvent('wheel', {
      ctrlKey: true, deltaY: -115, clientX: box.left + box.width / 2, cancelable: true,
    }));
  });
  await expect(label).not.toHaveText(initial);
  const zoomed = await label.innerText();
  await screen.getByRole('button', { name: 'Свернуть график' }).click();
  await expect(screen).toHaveCount(0);
  await expect(section).toBeVisible();
  await expect(section.getByTestId('chart-range-label')).toHaveText(zoomed);
  // Restore the full range before the subsequent pinch and pointer checks.
  await section.locator('.chart-plot, .bar-chart').evaluate(node => {
    node.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 120, cancelable: true }));
  });
  await expect(section.getByTestId('chart-range-label')).toHaveText(initial);
}

async function assertDarkSurface(locator, label) {
  const css = await locator.evaluate(element => {
    const style = getComputedStyle(element);
    return { color: style.backgroundColor, image: style.backgroundImage };
  });
  const stops = [...`${css.color} ${css.image}`.matchAll(/rgba?\(([^)]+)\)/g)].map(match => match[1].split(',').map(value => Number(value.trim())));
  const dark = stops.find(([r, g, b, alpha = 1]) => alpha > 0.5 && r + g + b < 180);
  assert.ok(dark, `${label}: expected a dark surface, got ${JSON.stringify(css)}`);
}

/** The redesigned sheets have no close button: swipe chrome, hint and accessibility all live in the custom Modal. */
async function assertSheetChrome(dialog) {
  await expect(dialog.locator('.sheet-chrome')).toHaveCount(1);
  await expect(dialog.locator('.sheet-dismiss-hint')).toBeVisible();
  await expect(dialog.locator('.sheet-dismiss-hint')).toHaveText('Потяните вниз, чтобы закрыть');
  await expect(dialog.getByRole('button', { name: /^(Закрыть|×|✕|X)$/ })).toHaveCount(0);
  assert.equal(await dialog.locator('.dialog-close, [aria-label="Закрыть"]').count(), 0, 'old close button is still in DOM');
}

async function noHorizontalOverflow(page, label) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(scrollWidth <= clientWidth, `${label}: horizontal document overflow (${scrollWidth} > ${clientWidth})`);
}

async function dialogFits(dialog, label) {
  const sizes = await dialog.evaluate(element => {
    const body = element.querySelector('.dialog-body');
    return { dialog: [element.scrollWidth, element.clientWidth], body: body ? [body.scrollWidth, body.clientWidth] : [0, 0] };
  });
  assert.ok(sizes.dialog[0] <= sizes.dialog[1] + 1, `${label}: dialog overflows horizontally (${sizes.dialog.join(' > ')})`);
  assert.ok(sizes.body[0] <= sizes.body[1] + 1, `${label}: dialog body overflows horizontally (${sizes.body.join(' > ')})`);
}

async function assertNoSliders(container, label) {
  assert.equal(await container.locator('input[type=range]').count(), 0, `${label}: range input is still present`);
  assert.equal(await container.getByRole('slider').count(), 0, `${label}: slider control is still present`);
}

/** Mouse swipe DOWN over the chrome or the heading; checks dragging/armed state before release. */
async function swipeDown(page, dialog, handle) {
  const box = await handle.boundingBox();
  assert.ok(box, 'swipe handle is visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 60, { steps: 6 });
  await expect(dialog).toHaveClass(/sheet-dragging/);
  await expect(dialog).not.toHaveClass(/sheet-armed/);
  await page.mouse.move(x, y + 125, { steps: 6 });
  await expect(dialog).toHaveClass(/sheet-armed/);
  await page.mouse.up();
}

const touchSessions = new Map();
async function touchTools(page) {
  let client = touchSessions.get(page);
  if (!client) {
    client = await page.context().newCDPSession(page);
    touchSessions.set(page, client);
  }
  const send = (type, points = []) => client.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map((point, id) => ({ id, x: Math.round(point.x), y: Math.round(point.y) })),
  });
  return {
    down: (...points) => send('touchStart', points),
    move: (...points) => send('touchMove', points),
    up: () => send('touchEnd', []),
  };
}

async function assertGestureChart(section) {
  await expect(section.getByTestId('chart-range-label')).toBeVisible();
  await expect(section.locator('[data-testid^="chart-zoom-"], .chart-hint')).toHaveCount(0);
}

/** Press-and-hold inspection: a plain hover must stay quiet, pointerdown + move shows values, pointerup hides. */
async function assertPressOnlyChart(page, plot, tooltip, { expectText, label }) {
  await expect(plot.locator('canvas').first()).toBeVisible();
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  const box = await plot.boundingBox();
  assert.ok(box, `${label}: chart is visible`);
  const y = box.y + box.height * 0.44;
  // Hover without pressing: no values.
  await page.mouse.move(box.x + box.width * 0.86, y);
  await page.waitForTimeout(350);
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
  // Hold and drag: values appear and change with the pointer.
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, y, { steps: 6 });
  await expect(tooltip).not.toHaveAttribute('aria-hidden', 'true');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText(expectText);
  const first = await tooltip.innerText();
  assert.match(first, /\d/, `${label}: tooltip must contain numeric values`);
  await page.mouse.move(box.x + box.width * 0.34, y, { steps: 8 });
  await expect.poll(async () => tooltip.innerText()).not.toBe(first);
  await page.mouse.up();
  await expect(tooltip).toHaveAttribute('aria-hidden', 'true');
}

async function assertActivityOrder(dialog) {
  const order = await dialog.evaluate(element => {
    const all = [...element.querySelectorAll('*')];
    const metrics = element.querySelector('.metrics');
    const stages = element.querySelector('.activity-stages');
    const dynamics = [...element.querySelectorAll('h3')].find(node => node.textContent?.includes('Динамика тренировки'));
    const timeline = element.querySelector('[data-testid="timeline"]');
    return [metrics, stages, dynamics, timeline].map(node => node ? all.indexOf(node) : -1);
  });
  assert.ok(order.every(index => index >= 0), `activity sections are present: ${order}`);
  assert.ok(order[0] < order[1] && order[1] < order[2] && order[2] < order[3],
    `activity order must be metrics → stages → dynamics → timeline, got ${order}`);
}

async function assertPlanOrder(dialog) {
  const order = await dialog.evaluate(element => {
    const all = [...element.querySelectorAll('*')];
    return ['.workout-map', '.workout-forecast', '.preserve-lines'].map(selector => {
      const node = element.querySelector(selector);
      return node ? all.indexOf(node) : -1;
    });
  });
  assert.ok(order.every(index => index >= 0), `plan map/forecast/notes are present: ${order}`);
  assert.ok(order[0] < order[1] && order[1] < order[2],
    `plan dialog order must be map → forecast → notes, got ${order}`);
}

let browser;
try {
  await expect.poll(async () => fetch(`${baseURL}/health`).then(r => r.ok).catch(() => false)).toBe(true);
  if (screenshots) await mkdir(screenshots, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.G_SIGN_CHROME });

  // ── Desktop: dark theme, overview, global FAB, widget tooltip, steps dialog ──
  stage('desktop 1440×1100: тёмная тема, обзор, 7 виджетов, FAB-меню, подсказка шагов');
  const desktop = await openPage(browser, { viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
  await expect(desktop.locator('html')).toHaveAttribute('data-theme', 'dark');
  await assertDarkSurface(desktop.locator('html'), 'html canvas');
  await assertGlass(desktop.locator('[data-widget]').first(), 'overview widget');
  assert.equal(await desktop.locator('[data-widget]').count(), 7, 'overview has 7 widgets');
  const widgetIds = await desktop.locator('[data-widget]').evaluateAll(nodes => nodes.map(node => node.dataset.widget));
  assert.equal(new Set(widgetIds).size, 7, 'widget ids are unique');
  for (const text of ['Календарь движения', 'Активность за неделю', 'Последняя ночь']) {
    assert.equal(await desktop.getByText(text, { exact: true }).count(), 0, `overview must not contain «${text}»`);
  }
  await assertNoSliders(desktop, 'overview');

  const globalFab = desktop.locator('.add-workout-fab');
  await expect(globalFab).toBeVisible();
  const fabBox = await globalFab.boundingBox();
  const viewport = desktop.viewportSize();
  assert.ok(fabBox.x + fabBox.width <= viewport.width && fabBox.y + fabBox.height <= viewport.height, 'global FAB fits inside the viewport');
  assert.ok(fabBox.x > viewport.width * 0.6 && fabBox.y > viewport.height * 0.6, 'global FAB sits in the bottom-right corner');
  await axe(desktop, 'overview');
  await capture(desktop, 'react-overview-desktop');

  // FAB → menu: working entries, disabled future entries, Escape returns focus.
  await globalFab.click();
  let fabMenu = desktop.locator('.fab-add-menu');
  await expect(fabMenu).toBeVisible();
  await expect(fabMenu.getByRole('menuitem')).toHaveCount(4);
  for (const label of ['Добавить тренировку', 'Добавить соревнование']) {
    await expect(fabMenu.getByRole('menuitem', { name: new RegExp(label) })).not.toHaveAttribute('aria-disabled', 'true');
  }
  for (const label of ['Импорт тренировки', 'Из шаблона']) {
    await expect(fabMenu.getByRole('menuitem', { name: new RegExp(label) })).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(fabMenu).toContainText(/скоро/i);
  await axe(desktop, 'overview with FAB menu');
  await capture(desktop, 'react-fab-menu-desktop');
  await desktop.keyboard.press('Escape');
  await expect(fabMenu).toHaveCount(0);
  await expect(globalFab).toBeFocused();

  const stepsWidget = desktop.locator('[data-widget="steps"]');
  const widgetTooltip = desktop.locator('[role=tooltip].ui-tooltip');
  await stepsWidget.hover();
  await expect(widgetTooltip).toBeVisible();
  await expect(widgetTooltip).toContainText('Шаги сегодня');
  await expect(widgetTooltip).not.toContainText('Открыть');
  // Leave the widget grid without hovering another tooltip trigger.
  const brandBox = await desktop.locator('.brand').boundingBox();
  await desktop.mouse.move(brandBox.x + 10, brandBox.y + 10, { steps: 20 });
  await expect(widgetTooltip).toHaveCount(0);
  await stepsWidget.focus();
  await expect(widgetTooltip).toBeVisible();
  await expect(widgetTooltip).toContainText('Шаги сегодня');
  await desktop.keyboard.press('Escape');
  await expect(widgetTooltip).toHaveCount(0);
  await expect(stepsWidget).toBeFocused();

  await stepsWidget.click();
  await expect(widgetTooltip).toBeVisible();
  await expect(desktop.getByRole('dialog')).toHaveCount(0);
  await desktop.keyboard.press('Escape');
  await expect(widgetTooltip).toHaveCount(0);

  // ── Desktop: sleep, zoomed timeline and weekly trend bars ─────────────────
  stage('desktop: сон — гипнограмма, масштаб жестами, press-only trend-bars, без range');
  await nav(desktop, 'Сон').click();
  await expect(desktop.getByRole('heading', { name: 'Гипнограмма' })).toBeVisible();
  await expect(desktop.getByTestId('timeline').first().locator('canvas').first()).toBeVisible();
  await assertNoSliders(desktop, 'sleep page');
  await expect(globalFab).toBeVisible();
  const sleepSections = desktop.getByTestId('timeline-section');
  await expect(sleepSections).toHaveCount(2);
  await assertGestureChart(sleepSections.first());
  await assertExpandedChart(desktop, sleepSections.first());
  await axe(desktop, 'sleep');
  await capture(desktop, 'react-sleep-desktop');
  await button(desktop, 'Неделя').click();
  const barSection = desktop.getByTestId('trend-bars-section');
  await barSection.waitFor();
  await expect(desktop.getByRole('group', { name: 'Часы сна по дням' }).locator('canvas').first()).toBeVisible();
  await assertNoSliders(desktop, 'weekly sleep page');
  await assertGestureChart(barSection);
  await assertExpandedChart(desktop, barSection);
  await assertPressOnlyChart(desktop, barSection.getByTestId('trend-bars'), barSection.getByTestId('chart-tooltip'), {
    expectText: 'Часы сна по дням', label: 'weekly sleep bars',
  });
  await axe(desktop, 'sleep week');

  // ── Desktop: profile heatmap ───────────────────────────────────────────────
  stage('desktop: профиль — GitHub-heatmap, tooltip, клавиатура, смена года, тёмные карточки');
  await nav(desktop, 'Профиль').click();
  const heatGroup = desktop.locator('[role=group][aria-label*="Дневные значения шагов"]');
  await expect(heatGroup).toBeVisible();
  await expect(heatGroup).toHaveAttribute('aria-label', /Дневные значения шагов за \d{4} год/);
  await assertGlass(desktop.locator('.heat-card'), 'heatmap card');
  await assertGlass(desktop.locator('.metric').first(), 'profile metric card');
  assert.equal(await desktop.locator('.heat-selection').count(), 0, 'old heat selection is gone');
  assert.equal(await desktop.getByText('Выберите день').count(), 0, 'no permanent «Выберите день» prompt');
  assert.equal(await desktop.getByText(/\d{4}-\d{2}-\d{2}/).count(), 0, 'no permanent ISO date on profile');
  assert.equal(await desktop.locator('.heat-card select').count(), 1, 'heatmap has exactly one select (year)');
  await expect(desktop.locator('.heat-card select')).toHaveAttribute('aria-label', 'Год активности');
  assert.equal(await desktop.locator('select[aria-label*="Месяц"], select[aria-label*="месяц"]').count(), 0, 'no month select');
  await expect(globalFab).toBeVisible();
  await noHorizontalOverflow(desktop, 'profile');
  await axe(desktop, 'profile');
  await capture(desktop, 'react-profile-desktop');

  const activeCell = desktop.locator('button.heat-square[tabindex="0"]');
  const activeDate = await activeCell.getAttribute('data-date');
  assert.match(activeDate, /^\d{4}-\d{2}-\d{2}$/);
  todayIso = activeDate;
  const heatTooltip = desktop.locator('#heat-tooltip[role=tooltip]');
  await activeCell.hover();
  await expect(heatTooltip).toBeVisible();
  await expect(heatTooltip).toContainText('шагов');
  await expect(activeCell).toHaveAttribute('aria-describedby', 'heat-tooltip');
  await desktop.keyboard.press('Escape');
  await expect(heatTooltip).toHaveCount(0);

  await activeCell.focus();
  await expect(heatTooltip).toBeVisible();
  const beforeArrow = await activeCell.getAttribute('data-date');
  await desktop.keyboard.press('ArrowLeft');
  const focusedCell = desktop.locator('button.heat-square:focus');
  await expect(focusedCell).toHaveCount(1);
  const afterArrow = await focusedCell.getAttribute('data-date');
  const expectedPrevious = new Date(Date.parse(`${beforeArrow}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  assert.equal(afterArrow, expectedPrevious, 'ArrowLeft moves the active heatmap cell one day back');
  assert.notEqual(afterArrow, beforeArrow);
  assert.equal(await desktop.locator('button.heat-square[tabindex="0"]').getAttribute('data-date'), afterArrow);
  assert.equal(await focusedCell.evaluate(node => document.activeElement === node), true, 'keyboard focus follows the cell');
  await expect(heatTooltip).toBeVisible();
  await expect(heatTooltip).toContainText('шагов');
  await desktop.keyboard.press('Escape');
  await expect(heatTooltip).toHaveCount(0);

  const yearSelect = desktop.locator('.heat-card select');
  const currentYear = await yearSelect.inputValue();
  const previousYear = String(Number(currentYear) - 1);
  await yearSelect.selectOption(previousYear);
  await expect(desktop.getByText('За этот год пока нет данных')).toBeVisible();
  await expect(heatGroup).toHaveCount(0);
  assert.equal(await desktop.locator('#heat-tooltip').count(), 0, 'year change clears the heat tooltip');
  await yearSelect.selectOption(currentYear);
  await expect(heatGroup).toBeVisible();
  await expect(desktop.getByText('За этот год пока нет данных')).toHaveCount(0);

  // ── Desktop: settings + trainer mode + coaching ────────────────────────────
  stage('desktop: настройки, режим тренера, coaching и приглашение; FAB скрыт на settings');
  await desktop.getByRole('button', { name: 'Настройки', exact: true }).click();
  await expect(desktop.getByRole('heading', { name: 'Режим аккаунта' })).toBeVisible();
  await button(desktop, 'Garmin').click();
  await expect(button(desktop, 'Подключить Garmin')).toBeDisabled();
  assert.equal(await desktop.locator('.add-workout-fab').count(), 0, 'global FAB is not rendered on settings');
  await axe(desktop, 'settings');
  await capture(desktop, 'react-settings-desktop');
  await button(desktop, 'Уведомления').click();
  await desktop.getByLabel('Присылать отчёты в Telegram').uncheck();
  await button(desktop, 'Сохранить настройки').click();
  await expect(desktop.getByText('Настройки сохранены.')).toBeVisible();
  await button(desktop, 'Аккаунт').click();
  await desktop.getByLabel('Я тренер').check();
  await button(desktop, 'Сохранить режим').click();
  await expect(desktop.getByText('Режим аккаунта сохранён.')).toBeVisible();

  await nav(desktop, 'Тренер').click();
  await expect(desktop.getByRole('heading', { name: 'Мои спортсмены' })).toBeVisible();
  await expect(globalFab).toBeVisible();
  await axe(desktop, 'coaching');
  await capture(desktop, 'react-coaching-desktop');
  const addAthlete = button(desktop, 'Добавить спортсмена');
  await addAthlete.click();
  const inviteDialog = desktop.getByRole('dialog', { name: 'Добавить спортсмена' });
  await inviteDialog.waitFor();
  await assertSheetChrome(inviteDialog);
  await axe(desktop, 'coaching invite dialog');
  await desktop.keyboard.press('Escape');
  await expect(inviteDialog).toHaveCount(0);
  await expect(addAthlete).toBeFocused();

  // ── Desktop: workouts — FAB menu, race editor, history, unlinked activity ──
  stage('desktop: тренировки — FAB-меню, соревнование, история и несвязанная активность');
  await nav(desktop, 'Тренировки').click();
  await expect(desktop.getByRole('heading', { name: 'Движение вперёд.' })).toBeVisible();
  await expect(desktop.getByRole('heading', { name: 'Календарь движения' })).toBeVisible();
  assert.equal(await desktop.getByText('Прошедшие и выполненные планы').count(), 0, 'old past-plans fold is gone');
  assert.equal(await desktop.getByRole('button', { name: 'Новый план', exact: true }).count(), 0, 'old header «Новый план» button is gone');
  await expect(globalFab).toBeVisible();

  // FAB → «Добавить соревнование» opens the editor in race mode (not saved).
  await globalFab.click();
  fabMenu = desktop.locator('.fab-add-menu');
  await fabMenu.waitFor();
  await fabMenu.getByRole('menuitem', { name: /Добавить соревнование/ }).click();
  let editor = desktop.getByRole('dialog', { name: 'Новая тренировка' });
  await editor.waitFor();
  await expect(editor.getByLabel('Тип события')).toHaveValue('race');
  await expect(editor.getByLabel('Вид спорта')).toHaveValue('running');
  await expect(editor.getByTestId('workout-map')).toBeVisible();
  await expect(globalFab).toBeHidden();
  await desktop.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(globalFab).toBeVisible();

  const history = button(desktop, 'История тренировок');
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await history.click();
  await expect(history).toHaveAttribute('aria-expanded', 'true');
  const activityCards = desktop.locator('.activity-card');
  await expect(activityCards.first()).toBeVisible();
  assert.ok(await activityCards.count() >= 2, 'history has multiple recorded activities');
  await expect(activityCards.first()).toHaveAttribute('data-sport', 'running');
  assert.equal((await activityCards.first().locator('.activity-emoji').innerText()).trim(), '🏃');
  assert.equal(await desktop.locator('.activity-card .g-sign-mark').count(), 0, 'no G-Sign mark before linking a plan');

  const unlinkedRow = activityCards.first();
  await unlinkedRow.click();
  let activityDialog = desktop.getByRole('dialog', { name: 'Утренний бег' });
  await activityDialog.waitFor();
  await expect(activityDialog.locator('[data-testid="timeline"] canvas').first()).toBeVisible();
  await assertSheetChrome(activityDialog);
  await assertNoSliders(activityDialog, 'unlinked activity dialog');
  await expect(activityDialog.locator('.activity-stages [data-testid="workout-bar"]')).toHaveCount(1);
  await expect(activityDialog.locator('.activity-stages .workout-bar-seg')).toHaveCount(1);
  await expect(activityDialog.locator('.activity-stage-note')).toBeVisible();
  await expect(activityDialog.locator('.activity-stages .g-sign-mark')).toHaveCount(0);
  await assertActivityOrder(activityDialog);
  await assertGestureChart(activityDialog.getByTestId('timeline-section').first());
  await axe(desktop, 'unlinked activity dialog');
  await capture(desktop, 'react-activity-unlinked-desktop');
  // Mouse swipe DOWN on the chrome: dragging → armed → closed, focus returns to the row.
  await swipeDown(desktop, activityDialog, activityDialog.locator('.sheet-chrome'));
  await expect(activityDialog).toHaveCount(0);
  await expect(unlinkedRow).toBeFocused();
  // Reopen and close with Escape too.
  await unlinkedRow.click();
  activityDialog = desktop.getByRole('dialog', { name: 'Утренний бег' });
  await activityDialog.waitFor();
  await desktop.keyboard.press('Escape');
  await expect(activityDialog).toHaveCount(0);
  await expect(unlinkedRow).toBeFocused();

  // ── Desktop: FAB plan, collapsed map, actions FAB, FIT, completion, mark ────
  stage('desktop: FAB-план — свёрнутая карта, actions FAB, FIT, completion, G-Sign-этапы, удаление');
  await globalFab.click();
  fabMenu = desktop.locator('.fab-add-menu');
  await fabMenu.waitFor();
  await fabMenu.getByRole('menuitem', { name: /Добавить тренировку/ }).click();
  editor = desktop.getByRole('dialog', { name: 'Новая тренировка' });
  await editor.waitFor();
  await editor.getByTestId('workout-map').waitFor();
  await assertSheetChrome(editor);
  await expect(globalFab).toBeHidden();
  await expect(editor.getByTestId('workout-map-list')).toBeVisible();
  await expect(editor.locator('button.map-card')).toHaveCount(5);
  await expect(editor.locator('button.map-card[aria-pressed]')).toHaveCount(5);
  assert.deepEqual(await editor.locator('button.map-card .map-number').allTextContents(), ['1', '2', '2.1', '2.2', '3']);
  await expect(editor.locator('.workout-map-toggle')).toHaveCount(0);
  await expect(editor.locator('.workout-bar-seg')).toHaveCount(12);
  assert.equal(await editor.getByLabel('Тип события').inputValue(), 'workout');
  await assertNoSliders(editor, 'plan editor');
  await noHorizontalOverflow(desktop, 'plan editor');
  await dialogFits(editor, 'plan editor');
  await editor.getByLabel('Название').fill('Проверка FIT');
  await editor.getByLabel('Заметки к тренировке').fill('Заметка для порядка блоков');
  await axe(desktop, 'plan editor');
  await capture(desktop, 'react-plan-editor-desktop');
  await button(editor, 'Сохранить тренировку').click();
  await expect(editor).toHaveCount(0);
  await expect(desktop.getByRole('dialog')).toHaveCount(0);
  await expect(globalFab).toBeVisible();

  const planCard = desktop.locator('.plan-card').filter({ hasText: 'Проверка FIT' });
  await expect(planCard).toHaveCount(1);
  await expect(planCard).toHaveAttribute('data-sport', 'running');
  assert.equal((await planCard.locator('.plan-card-emoji').innerText()).trim(), '🏃');
  await planCard.click();
  let planDialog = desktop.getByRole('dialog', { name: 'Проверка FIT' });
  await planDialog.waitFor();
  await expect(planDialog.getByTestId('workout-map')).toBeVisible();
  await expect(globalFab).toBeHidden();
  await assertSheetChrome(planDialog);
  await assertNoSliders(planDialog, 'plan dialog');
  await noHorizontalOverflow(desktop, 'plan dialog');
  await dialogFits(planDialog, 'plan dialog');

  // The map is collapsed by default; the proportional bar and toggle are there, no cards.
  const mapToggle = planDialog.locator('.workout-map-toggle');
  await expect(planDialog.getByTestId('workout-map-list')).toHaveCount(0);
  await expect(planDialog.locator('.map-card')).toHaveCount(0);
  await expect(planDialog.getByTestId('workout-bar')).toBeVisible();
  await expect(planDialog.locator('.workout-bar-seg')).toHaveCount(12);
  await expect(mapToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(mapToggle).toContainText('Развернуть карту');
  await planDialog.locator('.workout-forecast').waitFor();
  await expect(planDialog.locator('.workout-forecast')).toContainText('Ориентир для предстоящей тренировки');
  await expect(planDialog.locator('.workout-forecast')).not.toHaveAttribute('aria-busy', 'true');
  await expect(planDialog.locator('.preserve-lines')).toHaveText('Заметка для порядка блоков');
  await assertPlanOrder(planDialog);
  await axe(desktop, 'plan dialog collapsed');
  await capture(desktop, 'react-plan-dialog-desktop');

  // Plan actions live in the persistent FAB and its menu.
  let planFab = planDialog.locator('.dialog-fab .plan-fab-button');
  await expect(planFab).toBeVisible();
  await planFab.click();
  let actions = desktop.locator('.plan-actions-menu');
  await actions.waitFor();
  let actionItems = await actions.getByRole('menuitem').allInnerTexts();
  for (const required of ['Редактировать', 'Дублировать', 'Скачать FIT', 'Отметить выполненной', 'Удалить план G-Sign']) {
    assert.ok(actionItems.some(text => text.includes(required)), `plan actions menu must contain «${required}»: ${JSON.stringify(actionItems)}`);
  }
  await axe(desktop, 'plan actions menu');
  await capture(desktop, 'react-plan-actions-menu-desktop');
  await desktop.keyboard.press('Escape');
  await expect(actions).toHaveCount(0);
  await expect(planFab).toBeFocused();

  // Expand the map: five cards appear and the body scrolls while the FAB stays put.
  await mapToggle.click();
  await expect(planDialog.getByTestId('workout-map-list')).toBeVisible();
  await expect(planDialog.locator('.map-card')).toHaveCount(5);
  assert.deepEqual(await planDialog.locator('button.map-card .map-number').allTextContents(), ['1', '2', '2.1', '2.2', '3']);
  await expect(mapToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(mapToggle).toContainText('Свернуть карту');
  await dialogFits(planDialog, 'expanded plan dialog');
  const planBody = planDialog.locator('.dialog-body');
  const bodyOverflow = await planBody.evaluate(node => ({
    scrollable: node.scrollHeight > node.clientHeight + 10, overflow: getComputedStyle(node).overflowY,
  }));
  assert.ok(bodyOverflow.scrollable, 'expanded plan dialog scrolls inside .dialog-body');
  const fabBeforeScroll = await planFab.boundingBox();
  await planBody.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect.poll(async () => planBody.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  assert.equal(await planDialog.evaluate(node => node.scrollTop), 0, 'the dialog itself does not scroll — only .dialog-body does');
  const fabAfterScroll = await planFab.boundingBox();
  assert.ok(Math.abs(fabAfterScroll.x - fabBeforeScroll.x) < 1 && Math.abs(fabAfterScroll.y - fabBeforeScroll.y) < 1,
    'plan FAB stays anchored while .dialog-body scrolls');
  assert.equal(await planFab.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth;
  }), true, 'plan FAB is inside the viewport while scrolled to the bottom');
  await axe(desktop, 'plan dialog expanded');
  await planBody.evaluate(node => { node.scrollTop = 0; });
  await mapToggle.click();
  await expect(planDialog.getByTestId('workout-map-list')).toHaveCount(0);
  await expect(mapToggle).toContainText('Развернуть карту');

  // FIT download through the actions menu.
  await planFab.click();
  actions = desktop.locator('.plan-actions-menu');
  await actions.waitFor();
  const downloadPromise = desktop.waitForEvent('download');
  await actions.getByRole('menuitem', { name: /Скачать FIT/ }).click();
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^g-sign-\d+\.fit$/);
  assert.equal((await readFile(await download.path())).subarray(8, 12).toString(), '.FIT', 'downloaded file is a FIT archive');
  await expect(actions).toHaveCount(0);

  // Completion is a nested sheet; the linked record is today's Garmin activity.
  await planFab.click();
  actions = desktop.locator('.plan-actions-menu');
  await actions.waitFor();
  await actions.getByRole('menuitem', { name: /Отметить выполненной/ }).click();
  const completion = desktop.getByRole('dialog', { name: 'План выполнен' });
  await completion.waitFor();
  await expect(desktop.locator('[role=dialog]')).toHaveCount(2);
  await expect(desktop.getByRole('dialog')).toHaveCount(1);
  await assertSheetChrome(completion);
  await expect(completion.locator('.dialog-fab')).toHaveCount(0);
  const activitySelect = completion.getByLabel('Запись Garmin');
  await activitySelect.locator('option').nth(1).waitFor({ state: 'attached' });
  const optionTexts = await activitySelect.locator('option').allTextContents();
  const todayOption = optionTexts.find(text => text.startsWith(todayIso));
  assert.ok(todayOption, `completion select must contain today's activity (${todayIso}): ${JSON.stringify(optionTexts.slice(0, 3))}`);
  await activitySelect.selectOption({ label: todayOption });
  await button(completion, 'Сохранить выполнение').click();
  await expect(completion).toHaveCount(0);
  await expect(planDialog.getByText('✓ Выполнена')).toBeVisible();

  // Close the plan: the history entry linked to it carries the G-Sign mark.
  await desktop.keyboard.press('Escape');
  await expect(planDialog).toHaveCount(0);
  await expect(desktop.locator('.activity-card .g-sign-mark')).toHaveCount(1);
  const linkedRow = desktop.locator('.activity-card').filter({ has: desktop.locator('.g-sign-mark') });
  await expect(linkedRow).toHaveCount(1);
  const todayLabel = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(`${todayIso}T12:00:00Z`));
  await expect(linkedRow).toContainText(`${todayLabel} ·`);
  await linkedRow.click();

  const linkedDialog = desktop.getByRole('dialog', { name: 'Утренний бег' });
  await linkedDialog.waitFor();
  await expect(linkedDialog.locator('[data-testid="timeline"] canvas').first()).toBeVisible();
  await assertSheetChrome(linkedDialog);
  await expect(linkedDialog.locator('.activity-stages [data-testid="workout-bar"]')).toHaveCount(1);
  await expect(linkedDialog.locator('.activity-stages .workout-bar-seg')).toHaveCount(12);
  await expect(linkedDialog.locator('.activity-stages .g-sign-mark')).toHaveCount(1);
  await expect(linkedDialog.locator('.activity-stage-note')).toHaveCount(0);
  await assertActivityOrder(linkedDialog);
  await axe(desktop, 'linked activity dialog');
  await capture(desktop, 'react-activity-linked-desktop');
  await desktop.keyboard.press('Escape');
  await expect(linkedDialog).toHaveCount(0);
  await expect(linkedRow).toBeFocused();

  // Completed plans are not in the list anymore; reopen one through its calendar day.
  await expect(desktop.locator('.calendar-grid button')).toHaveCount(new Date(Date.UTC(+todayIso.slice(0,4), +todayIso.slice(5,7), 0)).getUTCDate());
  await desktop.locator('.calendar-card').getByText('Год', { exact: true }).click();
  await expect(desktop.locator('.year-grid button')).toHaveCount(12);
  await desktop.locator('.year-grid button').nth(+todayIso.slice(5,7) - 1).click();
  const todayCell = desktop.locator('.calendar-grid button[aria-current="date"]');
  await expect(todayCell).toHaveCount(1);
  await todayCell.click();
  const dayDialog = desktop.getByRole('dialog').filter({ hasText: 'Проверка FIT' });
  await dayDialog.waitFor();
  const dayPlanRow = dayDialog.locator('.row-button').filter({ hasText: 'Проверка FIT' });
  await expect(dayPlanRow).toHaveCount(1);
  await dayPlanRow.click();
  const reopened = desktop.getByRole('dialog', { name: 'Проверка FIT' });
  await reopened.waitFor();
  await expect(reopened.getByText('✓ Выполнена')).toBeVisible();
  await expect(reopened.locator('.workout-map-toggle')).toContainText('Развернуть карту');

  planFab = reopened.locator('.dialog-fab .plan-fab-button');
  await planFab.click();
  actions = desktop.locator('.plan-actions-menu');
  await actions.waitFor();
  actionItems = await actions.getByRole('menuitem').allInnerTexts();
  for (const required of ['Вернуть в планы', 'Статистика выполненной тренировки', 'Удалить план G-Sign']) {
    assert.ok(actionItems.some(text => text.includes(required)), `completed plan actions must contain «${required}»: ${JSON.stringify(actionItems)}`);
  }

  // Nested Confirm: cancel leaves the plan open.
  await actions.getByRole('menuitem', { name: /Удалить план G-Sign/ }).click();
  let removeConfirm = desktop.getByRole('dialog', { name: 'Удалить план G-Sign' });
  await removeConfirm.waitFor();
  await expect(desktop.locator('[role=dialog]')).toHaveCount(2);
  await expect(desktop.getByRole('dialog')).toHaveCount(1);
  await assertSheetChrome(removeConfirm);
  await removeConfirm.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(removeConfirm).toHaveCount(0);
  await expect(reopened).toBeVisible();

  // Return to plans from the FAB menu, then delete with a nested Confirm.
  await planFab.click();
  actions = desktop.locator('.plan-actions-menu');
  await actions.waitFor();
  await actions.getByRole('menuitem', { name: /Вернуть в планы/ }).click();
  await expect(actions).toHaveCount(0);
  await expect(reopened.getByText('✓ Выполнена')).toHaveCount(0);
  await expect.poll(async () => desktop.locator('.plan-card').filter({ hasText: 'Проверка FIT' }).count()).toBe(1);

  await planFab.click();
  actions = desktop.locator('.plan-actions-menu');
  await actions.waitFor();
  await actions.getByRole('menuitem', { name: /Удалить план G-Sign/ }).click();
  removeConfirm = desktop.getByRole('dialog', { name: 'Удалить план G-Sign' });
  await removeConfirm.waitFor();
  await expect(desktop.locator('[role=dialog]')).toHaveCount(2);
  await assertSheetChrome(removeConfirm);
  await removeConfirm.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(removeConfirm).toHaveCount(0);
  await expect(desktop.getByRole('dialog')).toHaveCount(0);
  await expect(desktop.locator('[role=dialog]')).toHaveCount(0);
  await expect(desktop.locator('.plan-card').filter({ hasText: 'Проверка FIT' })).toHaveCount(0);
  await expect(desktop.locator('.activity-card .g-sign-mark')).toHaveCount(0);
  await expect(globalFab).toBeVisible();

  // ── Mobile 390×844 ─────────────────────────────────────────────────────────
  stage('mobile 390×844: Telegram, nav-hidden, heatmap, pinch/zoom, touch swipe-down, FAB');
  const mobile = await openPage(browser, { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }, { telegram: true });
  assert.equal(mobile.viewportSize().width, 390);
  assert.equal(mobile.viewportSize().height, 844);
  await expect(mobile.locator('html')).toHaveAttribute('data-theme', 'dark');
  await assertDarkSurface(mobile.locator('html'), 'mobile html canvas');
  await assertGlass(mobile.locator('[data-widget]').first(), 'mobile widget');
  await expect(mobile.locator('html')).toHaveAttribute('data-telegram-ready', 'true');
  await expect(mobile.locator('html')).toHaveAttribute('data-telegram-expanded', 'true');
  assert.equal(await mobile.locator('html').evaluate(node => getComputedStyle(node).getPropertyValue('--tg-inset-top').trim()), '18px', 'Telegram safe-area + content insets are applied');
  await noHorizontalOverflow(mobile, 'mobile overview');
  await expect(mobile.locator('.add-workout-fab')).toBeVisible();
  await capture(mobile, 'react-overview-mobile');

  for (const widget of await mobile.locator('[data-widget]').all()) {
    await widget.tap();
    await expect(mobile.locator('[role=tooltip].ui-tooltip')).toBeVisible();
    await expect(mobile.getByRole('dialog')).toHaveCount(0);
    await expect(nav(mobile, 'Обзор')).toHaveAttribute('aria-current', 'page');
    await mobile.locator('h1').tap();
    await expect(mobile.locator('[role=tooltip].ui-tooltip')).toHaveCount(0);
  }
  // The last widget is below the fold. Reveal the auto-hidden navigation first.
  await mobile.evaluate(() => window.scrollTo(0, 0));
  await expect(mobile.locator('#navigation')).not.toHaveAttribute('inert', '');
  await nav(mobile, 'Сон').tap();
  await expect(nav(mobile, 'Сон')).toHaveAttribute('aria-current', 'page');
  await expect(mobile.locator('main')).not.toBeFocused();
  await noHorizontalOverflow(mobile, 'sleep after a single tap');
  const slide = await touchTools(mobile);
  for (const [from, to, page] of [[310, 70, 'Тренировки'], [70, 310, 'Сон'], [70, 310, 'Обзор']]) {
    await slide.down({ x: from, y: 200 });
    for (let i = 1; i <= 8; i++) {
      await slide.move({ x: from + (to - from) * i / 8, y: 200 });
      await delay(16);
    }
    await slide.up();
    await expect(nav(mobile, page)).toHaveAttribute('aria-current', 'page');
    await expect(mobile.locator('#navigation [aria-current]')).toHaveCount(1);
    const lens = await mobile.locator('.nav-lens').boundingBox();
    const link = await nav(mobile, page).boundingBox();
    assert.ok(Math.abs(lens.x - link.x) < 1, 'the active indicator follows the swipe');
  }
  const mobileMenu = mobile.locator('#navigation');
  await mobile.evaluate(() => window.scrollTo(0, 320));
  await expect(mobileMenu).toHaveClass(/nav-hidden/);
  await expect(mobileMenu).toHaveAttribute('inert', '');
  await mobile.evaluate(() => window.scrollTo(0, 310));
  await expect(mobileMenu).toHaveClass(/nav-hidden/);
  await mobile.evaluate(() => window.scrollTo(0, 150));
  await expect(mobileMenu).not.toHaveClass(/nav-hidden/);
  await expect(mobileMenu).not.toHaveAttribute('inert', '');
  await mobile.evaluate(() => window.scrollTo(0, 0));

  await nav(mobile, 'Профиль').click();
  const mobileHeat = mobile.locator('[role=group][aria-label*="Дневные значения шагов"]');
  await expect(mobileHeat).toBeVisible();
  await noHorizontalOverflow(mobile, 'mobile profile');
  const heatScroll = mobile.locator('.heat-scroll');
  await heatScroll.evaluate(node => node.scrollIntoView({ block: 'center' }));
  await mobile.waitForTimeout(350);
  const heatScrollStart = await heatScroll.evaluate(node => ({ left: node.scrollLeft, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }));
  assert.ok(heatScrollStart.scrollWidth > heatScrollStart.clientWidth, 'heatmap scrolls horizontally inside its own scroller');
  assert.ok(heatScrollStart.left > 0, 'heatmap opens scrolled towards the current date');
  await axe(mobile, 'mobile profile');
  await capture(mobile, 'react-profile-mobile');

  const touch = await touchTools(mobile);
  const scrollBox = await heatScroll.boundingBox();
  assert.ok(scrollBox, 'heat scroller is visible');
  const swipeY = scrollBox.y + scrollBox.height * 0.42;
  const swipeStartX = scrollBox.x + scrollBox.width * 0.3;
  await touch.down({ x: swipeStartX, y: swipeY });
  for (let step = 1; step <= 10; step++) {
    await delay(16);
    await touch.move({ x: swipeStartX + step * 14, y: swipeY });
  }
  await touch.up();
  await mobile.waitForTimeout(400);
  const heatScrollAfter = await heatScroll.evaluate(node => node.scrollLeft);
  assert.notEqual(heatScrollAfter, heatScrollStart.left, 'horizontal finger swipe scrolls the heatmap');

  // Dismiss any drag tooltip, then tap the active cell to inspect it.
  await mobile.evaluate(() => window.scrollTo(0, 0));
  await expect(mobile.locator('#heat-tooltip')).toHaveCount(0);
  const activeHeat = mobile.locator('button.heat-square[tabindex="0"]');
  await activeHeat.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
  await mobile.waitForTimeout(350);
  let activeHeatBox = await activeHeat.boundingBox();
  const mobileFabBox = await mobile.locator('.add-workout-fab').boundingBox();
  // The fixed FAB can cover the bottom-right corner; scroll a little if it overlaps the cell.
  if (activeHeatBox && mobileFabBox && activeHeatBox.x < mobileFabBox.x + mobileFabBox.width && activeHeatBox.x + activeHeatBox.width > mobileFabBox.x
    && activeHeatBox.y < mobileFabBox.y + mobileFabBox.height && activeHeatBox.y + activeHeatBox.height > mobileFabBox.y) {
    await mobile.evaluate(() => window.scrollBy(0, 160));
    await mobile.waitForTimeout(300);
    activeHeatBox = await activeHeat.boundingBox();
  }
  assert.ok(activeHeatBox, 'heat cell is visible after scrolling');
  const activeLabel = await activeHeat.getAttribute('aria-label');
  await touch.down({ x: activeHeatBox.x + activeHeatBox.width / 2, y: activeHeatBox.y + activeHeatBox.height / 2 });
  const mobileHeatTip = mobile.locator('#heat-tooltip[role=tooltip]');
  await expect(mobileHeatTip).toBeVisible();
  await expect(mobileHeatTip).toContainText(activeLabel.split(':')[0]);
  await expect(mobileHeatTip).toContainText('шагов');
  const beforeInspect = await heatScroll.evaluate(node => node.scrollLeft);
  await delay(220);
  for (let i = 1; i <= 6; i++) {
    await touch.move({ x: activeHeatBox.x + activeHeatBox.width / 2 - 10 * i, y: activeHeatBox.y + activeHeatBox.height / 2 });
    await delay(30);
  }
  await expect(mobileHeatTip).not.toContainText(activeLabel.split(':')[0]);
  assert.equal(await heatScroll.evaluate(node => node.scrollLeft), beforeInspect);
  await touch.up();
  await mobile.waitForTimeout(200);
  await mobile.evaluate(() => window.scrollTo(0, 0));
  await expect(mobileHeatTip).toHaveCount(0);
  await expect(mobileMenu).not.toHaveClass(/nav-hidden/);

  // Keyboard tools hide/restore the mobile navigation; the FAB is not rendered on settings.
  await mobile.getByRole('button', { name: 'Настройки', exact: true }).click();
  await expect(mobile.getByRole('heading', { name: 'Режим аккаунта' })).toBeVisible();
  assert.equal(await mobile.locator('.add-workout-fab').count(), 0, 'mobile FAB is hidden on settings');
  await button(mobile, 'История').click();
  await expect(mobile.getByRole('heading', { name: 'Загрузить старую историю' })).toBeVisible();
  await button(mobile, 'Уведомления').click();
  await mobile.getByLabel('Часовой пояс IANA').focus();
  await expect(mobileMenu).toHaveAttribute('inert', '');
  await expect(mobileMenu).toHaveClass(/nav-hidden/);
  await button(mobile, 'Готово').click();
  await expect(mobileMenu).not.toHaveAttribute('inert', '');
  await expect(mobileMenu).not.toHaveClass(/nav-hidden/);

  await nav(mobile, 'Тренировки').click();
  await expect(mobile.getByRole('heading', { name: 'Движение вперёд.' })).toBeVisible();
  await noHorizontalOverflow(mobile, 'mobile workouts');
  await expect(mobile.locator('.add-workout-fab')).toBeVisible();
  const calendar = mobile.locator('.calendar-grid');
  await calendar.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const monthInput = mobile.getByLabel('Месяц календаря');
  const initialMonth = await monthInput.inputValue();
  await expect(mobile.locator('.calendar-card').getByText('Сегодня')).toHaveCount(0);
  const gridBox = await calendar.boundingBox();
  const gridY = gridBox.y + gridBox.height / 2;
  await touch.down({ x: 275, y: gridY });
  for (let i = 1; i <= 8; i++) {
    await touch.move({ x: 275 - i * 19, y: gridY });
    await delay(22);
  }
  await touch.up();
  await expect(monthInput).not.toHaveValue(initialMonth);
  assert.equal((await calendar.boundingBox()).height, gridBox.height);
  await expect(mobile.getByRole('dialog')).toHaveCount(0);
  await mobile.getByLabel('Предыдущий период').click();
  await expect(monthInput).toHaveValue(initialMonth);
  await button(mobile, 'История тренировок').click();
  const mobileRow = mobile.locator('.activity-card').filter({ hasText: 'Утренний бег' }).first();
  await mobileRow.waitFor();
  await mobileRow.click();
  const mobileWorkout = mobile.getByRole('dialog', { name: 'Утренний бег' });
  await mobileWorkout.waitFor();
  const mobilePlot = mobileWorkout.getByTestId('timeline').first();
  await mobilePlot.locator('canvas').first().waitFor();
  await assertSheetChrome(mobileWorkout);
  await assertNoSliders(mobileWorkout, 'mobile activity dialog');
  await noHorizontalOverflow(mobile, 'mobile activity dialog');
  await expect(mobile.locator('.add-workout-fab')).toBeHidden();
  await axe(mobile, 'mobile activity dialog');
  await capture(mobile, 'react-workout-mobile');

  await assertExpandedChart(mobile, mobileWorkout.getByTestId('timeline-section').first());
  // Pinch out on the timeline zooms the time range; reset brings the full range back.
  const mobileSection = mobileWorkout.getByTestId('timeline-section').first();
  const mobileRange = mobileSection.getByTestId('chart-range-label');
  const mobileReset = mobileSection.getByTestId('chart-zoom-reset');
  const mobileInitialRange = (await mobileRange.innerText()).trim();
  await expect(mobileReset).toHaveCount(0);
  await mobilePlot.scrollIntoViewIfNeeded();
  await mobile.waitForTimeout(300);
  const mobilePlotBox = await mobilePlot.boundingBox();
  assert.ok(mobilePlotBox, 'mobile chart is visible');
  const pinchX = mobilePlotBox.x + mobilePlotBox.width / 2;
  const pinchY = mobilePlotBox.y + mobilePlotBox.height * 0.5;
  await touch.down({ x: pinchX - 30, y: pinchY }, { x: pinchX + 30, y: pinchY });
  await delay(120);
  await touch.move({ x: pinchX - 60, y: pinchY }, { x: pinchX + 60, y: pinchY });
  await delay(120);
  await touch.move({ x: pinchX - 100, y: pinchY }, { x: pinchX + 100, y: pinchY });
  await delay(180);
  await expect.poll(async () => (await mobileRange.innerText()).trim()).not.toBe(mobileInitialRange);
  await touch.up();
  await mobile.waitForTimeout(350);
  assert.equal(await mobileSection.getByTestId('chart-tooltip').getAttribute('aria-hidden'), 'true', 'pinch does not leave a tooltip open');
  await touch.down({ x: pinchX - 100, y: pinchY }, { x: pinchX + 100, y: pinchY });
  await delay(100);
  await touch.move({ x: pinchX - 18, y: pinchY }, { x: pinchX + 18, y: pinchY });
  await delay(120);
  await touch.up();
  await expect.poll(async () => (await mobileRange.innerText()).trim()).toBe(mobileInitialRange);
  await expect(mobileReset).toHaveCount(0);

  // Touch swipe DOWN on the chrome: dragging → armed → closed, focus returns to the row.
  const mobileChromeBox = await mobileWorkout.locator('.sheet-chrome').boundingBox();
  assert.ok(mobileChromeBox, 'mobile sheet chrome is visible');
  const touchX = mobileChromeBox.x + mobileChromeBox.width / 2;
  const touchY = mobileChromeBox.y + mobileChromeBox.height / 2;
  await touch.down({ x: touchX, y: touchY });
  for (let step = 1; step <= 4; step++) {
    await delay(25);
    await touch.move({ x: touchX, y: touchY + step * 20 });
  }
  await expect(mobileWorkout).toHaveClass(/sheet-dragging/);
  await expect(mobileWorkout).not.toHaveClass(/sheet-armed/);
  for (let step = 5; step <= 8; step++) {
    await delay(25);
    await touch.move({ x: touchX, y: touchY + step * 20 });
  }
  await expect(mobileWorkout).toHaveClass(/sheet-armed/);
  await touch.up();
  await expect(mobileWorkout).toHaveCount(0);
  await expect(mobileRow).toBeFocused();
  await expect(mobile.locator('.add-workout-fab')).toBeVisible();

  // Mobile FAB menu → plan editor, no overflow, close via Escape.
  await mobile.locator('.add-workout-fab').click();
  const mobileFabMenu = mobile.locator('.fab-add-menu');
  await mobileFabMenu.waitFor();
  await expect(mobileFabMenu.getByRole('menuitem')).toHaveCount(4);
  await axe(mobile, 'mobile FAB menu');
  await capture(mobile, 'react-fab-menu-mobile');
  await mobileFabMenu.getByRole('menuitem', { name: /Добавить тренировку/ }).click();
  const mobileEditor = mobile.getByRole('dialog', { name: 'Новая тренировка' });
  await mobileEditor.waitFor();
  await expect(mobileEditor.getByTestId('workout-map-list')).toBeVisible();
  await expect(mobileEditor.locator('.map-card')).toHaveCount(5);
  await expect(mobileEditor.locator('.workout-bar-seg')).toHaveCount(12);
  await expect(mobile.locator('.add-workout-fab')).toBeHidden();
  await assertNoSliders(mobileEditor, 'mobile plan editor');
  await noHorizontalOverflow(mobile, 'mobile plan editor');
  await dialogFits(mobileEditor, 'mobile plan editor');
  for (const type of ['date', 'time']) {
    const input = mobileEditor.locator(`input[type="${type}"]`).first();
    assert.ok(await input.evaluate(node => {
      const box = node.getBoundingClientRect();
      const field = node.parentElement.getBoundingClientRect();
      return box.left >= field.left - 1 && box.right <= field.right + 1 && box.right <= innerWidth;
    }), `${type} fits inside its field`);
  }
  await axe(mobile, 'mobile plan editor');
  await capture(mobile, 'react-plan-editor-mobile');
  await mobile.keyboard.press('Escape');
  await expect(mobileEditor).toHaveCount(0);
  await expect(mobile.locator('.add-workout-fab')).toBeVisible();

  // ── Garmin MFA fixture in a non-demo account context ──────────────────────
  stage('account context: Garmin MFA fixture, настройки и отключение сессии');
  const account = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1100 }, reducedMotion: 'reduce' });
  await account.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  await account.route('https://tile.openstreetmap.org/**', route => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64'),
  }));
  let connection = { available: true, connected: false, pending: false, reason: '' };
  await account.route('**/api/dashboard?**', async route => {
    const response = await route.fetch({ timeout: 10000 });
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, status: { ...json.status, demo: false }, watch_delivery: connection } });
  });
  await account.route('**/api/connect/status', route => route.fulfill({ json: connection }));
  await account.route('**/api/connect/login', route => {
    const body = route.request().postDataJSON();
    assert.deepEqual(body, connection.pending ? { code: '123456' } : { email: 'fixture@example.invalid', password: 'browser-fixture' });
    connection = { ...connection, connected: connection.pending, pending: !connection.pending };
    return route.fulfill({ json: connection });
  });
  await account.route('**/api/connect/session', route => {
    assert.equal(route.request().method(), 'DELETE');
    connection = { ...connection, connected: false, pending: false };
    return route.fulfill({ json: connection });
  });
  const settings = await account.newPage();
  monitor(settings);
  await settings.goto('/#settings');
  await expect(settings.getByRole('heading', { name: 'Всё под вас.' })).toBeVisible();
  await button(settings, 'Garmin').click();
  await expect(button(settings, 'Подключить Garmin')).toBeEnabled();
  await button(settings, 'Альтернативное подключение Garmin Connect').click();
  await settings.getByLabel('Email Garmin').fill('fixture@example.invalid');
  await settings.getByLabel('Пароль Garmin').fill('browser-fixture');
  await button(settings, 'Войти в Garmin Connect').click();
  await expect(settings.getByLabel('Код Garmin')).toBeFocused();
  await settings.getByLabel('Код Garmin').fill('123456');
  await button(settings, 'Подтвердить код').click();
  const disconnect = button(settings, 'Отключить отправку тренировок');
  await expect(disconnect).toBeVisible();
  await disconnect.click();
  const disconnectConfirm = settings.getByRole('dialog', { name: 'Отключить отправку тренировок' });
  await disconnectConfirm.waitFor();
  await assertSheetChrome(disconnectConfirm);
  await disconnectConfirm.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(disconnect).toHaveCount(0);
  assert.deepEqual(connection, { available: true, connected: false, pending: false, reason: '' }, 'Garmin session was removed via DELETE');

  stage('mobile: повторные переходы и назначения двух спортсменов');
  const tabs = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true });
  await tabs.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const coach = { id: 'coach', name: 'Тренер', trainer: true };
  const clients = ['Первый', 'Второй'].map((name, i) => ({
    id: i + 1, coach, athlete: { id: String(i + 1), name }, status: 'active',
  }));
  const sent = clients.map(({ id }) => ({
    id, relation_id: id, from_coach: true, status: 'pending', plan: { title: 'План ' + id, date: '2026-12-18', notes: 'Задание ' + id },
  }));
  await tabs.route('**/api/coaching', route => route.fulfill({ json: { profile: coach, relationships: clients, assignments: sent } }));
  await tabs.route('**/api/coaching/relationships/*/notes', route => route.fulfill({ json: { body: '' } }));
  await tabs.route('**/api/coaching/relationships/*/athlete', route => route.fulfill({ json: { plans: [], activities: [] } }));
  let summaryRequests = 0;
  await tabs.route('**/api/training-summary', async route => {
    summaryRequests++;
    await delay(650);
    await route.continue();
  });
  const check = await tabs.newPage();
  monitor(check);
  await check.goto('/');
  await check.locator('.widget-steps').waitFor();
  await check.evaluate(() => {
    window.maxTabWidth = 0;
    const until = performance.now() + 1200;
    function sample() {
      window.maxTabWidth = Math.max(window.maxTabWidth, document.documentElement.scrollWidth);
      if (performance.now() < until) requestAnimationFrame(sample);
    }
    sample();
  });
  await nav(check, 'Тренировки').tap();
  await expect(nav(check, 'Тренировки')).toHaveAttribute('aria-current', 'page');
  await expect(check.locator('.calendar-card')).toBeVisible();
  await expect(check.locator('.metrics .metric')).toHaveCount(4);
  await nav(check, 'Тренер').tap();
  await expect(check.getByText(/План [12]/)).toHaveCount(0);
  for (const client of clients) {
    await check.locator('.relation').filter({ hasText: client.athlete.name }).getByText('Тренировки и записи').tap();
    const person = check.getByRole('dialog');
    const group = person.getByRole('button', { name: 'Отправленные тренировки · 1' });
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await group.tap();
    const entry = person.getByRole('button', { name: new RegExp('План ' + client.id) });
    await expect(entry).toHaveAttribute('aria-expanded', 'false');
    await expect(person.getByText('План ' + (3 - client.id), { exact: false })).toHaveCount(0);
    await entry.tap();
    await expect(person.getByText('Задание ' + client.id)).toBeVisible();
    await check.keyboard.press('Escape');
    await expect(person).toHaveCount(0);
  }
  await nav(check, 'Тренировки').tap();
  await expect(check.locator('.page-content')).toHaveAttribute('data-returning', 'true');
  await expect(check.locator('.metrics .metric')).toHaveCount(4);
  assert.equal(summaryRequests, 1);
  assert.equal(await check.evaluate(() => window.maxTabWidth), 390);
  await tabs.close();

  stage('mobile: согласие на доступ, изменение разрешений и сохранение отдельной копии');
  const privacy = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, hasTouch: true });
  await privacy.route('https://telegram.org/js/telegram-web-app.js*', route => route.fulfill({ body: '', contentType: 'application/javascript' }));
  const athlete = { id: 'runner', name: 'Спортсмен', trainer: false };
  const relationship = { id: 8, coach, athlete, status: 'pending' };
  const original = { id: 3, title: 'Исходный бег', date: todayIso, minutes: 25 };
  const proposal = { id: 9, relation_id: 8, from_coach: true, status: 'pending', replaces_plan_id: 3,
    original, plan: { ...original, title: 'Бег с изменениями', minutes: 45 } };
  let copied = false;
  await privacy.route('**/api/coaching', route => route.fulfill({ json: {
    profile: athlete, relationships: [relationship], assignments: relationship.status === 'active' && !copied ? [proposal] : [],
  } }));
  await privacy.route('**/api/coaching/invitations/8', route => {
    const body = route.request().postDataJSON();
    relationship.status = body.accept ? 'active' : 'revoked';
    relationship.restrictions = body.restrictions;
    return route.fulfill({ json: body });
  });
  await privacy.route('**/api/coaching/relationships/8/access', route => {
    relationship.restrictions = route.request().postDataJSON();
    return route.fulfill({ json: relationship.restrictions });
  });
  await privacy.route('**/api/coaching/assignments/9', route => {
    const body = route.request().postDataJSON();
    copied = body.accept && body.as_copy;
    return route.fulfill({ json: { status: 'accepted' } });
  });
  const share = await privacy.newPage();
  monitor(share);
  await share.goto('/?section=coaching');
  await expect(share.getByLabel('GPS-маршруты активностей')).not.toBeChecked();
  await share.getByRole('button', { name: 'Принять приглашение' }).tap();
  await share.getByRole('button', { name: 'Доступ тренера' }).tap();
  assert.equal(relationship.restrictions.hide_routes, true);
  await share.getByLabel('Комментарии и оценки нагрузки').uncheck();
  await share.getByRole('button', { name: 'Сохранить доступ' }).tap();
  await expect(share.getByText('Доступ тренера обновлён.')).toBeVisible();
  assert.equal(relationship.restrictions.hide_feedback, true);
  await share.getByRole('button', { name: /Исходный план/ }).tap();
  await expect(share.getByText(/25 мин/)).toBeVisible();
  await noHorizontalOverflow(share, 'athlete permissions');
  await axe(share, 'athlete permissions');
  await share.getByRole('button', { name: 'Сохранить отдельно' }).tap();
  await expect(nav(share, 'Тренировки')).toHaveAttribute('aria-current', 'page');
  assert.equal(copied, true);
  await privacy.close();

  assert.deepEqual(failures, [], 'Browser console, page and network errors');
  console.log(`\n✓ G-Sign React UI: все браузерные проверки пройдены (${stages.length} сценариев).`);
  console.log('  Покрыто: тёмная тема, Telegram bridge, обзор/виджеты/tooltip, масштаб жестами + press-only графики, свайп модалок вниз (mouse/touch, armed, heading/chrome), overlay/Escape/фокус, вложенные Confirm, FAB-меню и создание плана, sport-tinted карточки/эмодзи, G-Sign-метка и 12 этапов, свёрнутая карта плана и actions FAB, FIT/completion/удаление, heatmap, coaching, настройки и Garmin MFA, mobile pinch/touch-сценарии.');
  console.log('  axe-core (wcag2a/wcag2aa/wcag21a/wcag21aa): 0 нарушений, в т.ч. с открытыми FAB/actions меню и PlanDialog/ActivityDialog; ошибок консоли/сети: 0.');
  console.log(`  Скриншоты: ${screenshots ?? 'выключены (G_SIGN_SCREENSHOTS не задан)'}.`);
} catch (error) {
  console.error(`\n✗ Browser test failed at stage: ${stageName}`);
  throw error;
} finally {
  try {
    if (browser) {
      try {
        for (const context of browser.contexts()) {
          await context.unrouteAll({ behavior: 'wait' });
        }
      } finally {
        await browser.close();
      }
    }
  } finally {
    demo.kill('SIGTERM');
    await stopped;
    await rm(run, { recursive: true, force: true });
  }
}
