#!/usr/bin/env node
/** Private App Review walkthrough on one physical Mobile Next iPhone. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";

const origin = "https://app.mobilenext.ai";
const bundle = "com.decalab.activitymapper";
const limit = 430;
const usage = `pnpm record:mobile --check path/to/app.ipa      Local checks only
pnpm record:mobile --preflight path/to/app.ipa  Also check fleet and balance, no upload
pnpm record:mobile --public path/to/app.ipa     Record launch, registration and sign-in screens
pnpm record:mobile --record path/to/app.ipa     Sign in and reach Training observation review
pnpm record:mobile --save-training path/to/app.ipa  Also save one Training record and view deletion settings
pnpm record:mobile --settings-only path/to/app.ipa  Sign in and show account deletion information only
pnpm record:mobile --download SESSION_UUID       Retrieve video without another device

Live runs upload the IPA and request one physical iPhone. Minimum charge 5 minutes.
Mobile Next organization members can see the recording. Use only a dedicated demo login.
No account is created or deleted. No automatic reallocation. See mobile/RECORDING.md.`;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function inspectIpa(path) {
  check(path.endsWith(".ipa"), "Supply an iPhone .ipa, not a simulator build.");
  const file = resolve(path);
  const entries = execFileSync("unzip", ["-Z1", file], {
    encoding: "utf8",
  }).split("\n");
  const plist = entries.filter((name) =>
    /^Payload\/[^/]+\.app\/Info\.plist$/.test(name),
  );
  check(
    plist.length === 1 &&
      entries.includes(plist[0].replace("Info.plist", "main.jsbundle")),
    "Expected a standalone iOS app with bundled JavaScript.",
  );
  const input = execFileSync("unzip", ["-p", file, plist[0]]);
  const info = JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], { input }),
  );
  check(
    info.CFBundleIdentifier === bundle &&
      info.CFBundleSupportedPlatforms?.includes("iPhoneOS"),
    "Expected Activity Mapper for a physical iPhone.",
  );
  return {
    version: info.CFBundleShortVersionString,
    build: info.CFBundleVersion,
    sha256: createHash("sha256").update(readFileSync(file)).digest("hex"),
  };
}

export function assertBudget(resources) {
  const seconds = resources.find(
    (item) => item.resource === "mobile",
  )?.secondsRemaining;
  check(
    Number.isFinite(seconds) && seconds >= 300,
    "Need at least 300 included Mobile Next seconds. No device requested.",
  );
  return seconds;
}

async function hidden(label) {
  check(process.stdin.isTTY, "Use an interactive terminal for hidden input.");
  const rl = createInterface({
    input: process.stdin,
    output: new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    }),
    terminal: true,
  });
  process.stderr.write(label + " (hidden): ");
  try {
    const value = await rl.question("");
    check(value.length > 0, "Empty input. Stopped before requesting a phone.");
    return value;
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

async function request(url, opts = {}, ms = 15000) {
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(ms),
    ...opts,
  });
  check(res.ok, "Provider returned HTTP " + res.status);
  return res;
}

export function provider(token) {
  const auth = { Authorization: "Bearer " + token };
  let id = 0,
    sid,
    conversation;
  async function api(path, data) {
    const opts = { headers: { ...auth } };
    if (data !== undefined) {
      opts.method = "POST";
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(data);
    }
    const res = await request(
      origin + "/api/v1" + path,
      opts,
      path.endsWith("/complete") ? 60000 : 10000,
    );
    return res.json();
  }

  async function rpc(method, params) {
    const headers = {
      ...auth,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    const msg = { jsonrpc: "2.0", method, params };
    if (method !== "notifications/initialized") msg.id = ++id;
    const res = await request(origin + "/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify(msg),
    }).catch((error) => {
      throw new Error((params.name ?? method) + ": " + safeMessage(error));
    });
    sid = res.headers.get("mcp-session-id") ?? sid;
    const body = await res.text();
    if (!msg.id) return;
    const line = body.split(/\r?\n/).findLast((v) => v.startsWith("data:"));
    const reply = JSON.parse(line ? line.slice(5) : body);
    check(
      reply.result && !reply.result.isError,
      "Mobile Next failed at " + (params.name ?? method),
    );
    return reply.result;
  }
  async function invoke(name, args = {}) {
    const result = await rpc("tools/call", {
      name: "mobilenext_" + name,
      arguments: { ...args, conversation_id: conversation },
    });
    const text = result.content
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("\n");
    conversation =
      text.match(/conversation_id["']?\s*:\s*["']?([\w-]+)/)?.[1] ??
      conversation;
    return { text, content: result.content };
  }
  async function call(name, args) {
    return (await invoke(name, args)).text;
  }
  async function screenshot(device) {
    const { content } = await invoke("take_screenshot", {
      device,
      format: "png",
      maxSize: 4096,
    });
    const png = content.find(
      (part) => part.type === "image" && part.mimeType === "image/png",
    );
    check(png, "Mobile Next did not return a native PNG.");
    return Buffer.from(png.data, "base64");
  }
  async function preflight() {
    const seconds = assertBudget((await api("/billing/balance")).resources);
    await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "activity-mapper-review", version: "1" },
    });
    await rpc("notifications/initialized", {});
    const { tools } = await rpc("tools/list", {});
    check(
      tools.find((t) => t.name === "mobilenext_allocate_device")?.inputSchema
        .properties.captureVideo,
      "Session recording unavailable.",
    );
    const fleet = await call("list_available_devices", { platform: "ios" });
    const phones = [
      ...fleet.matchAll(
        /type:\s*real\s+name:\s*(Apple iPhone [\w .+-]+)\s+version:\s*([\d.]+)/g,
      ),
    ];
    check(phones.length, "No eligible iPhone found.");
    phones.sort((a, b) => b[2].localeCompare(a[2], "en", { numeric: true }));
    const [, name, version] = phones[0];
    console.log(
      seconds + " included seconds available. " + name + ", iOS " + version,
    );
    return { name, version };
  }
  async function upload(path, info) {
    const bytes = readFileSync(path);
    let file = await api("/files", {
      filename: "activity-mapper.ipa",
      filesize: bytes.length,
      sha256: info.sha256,
      expiresInDays: 1,
    });
    if (file.upload) {
      const { url, headers } = file.upload;
      check(new URL(url).protocol === "https:", "Expected HTTPS storage.");
      await request(url, { method: "PUT", headers, body: bytes }, 90000);
      file = await api("/files/" + file.id + "/complete", {});
    }
    check(
      file.status === "ready" &&
        file.platform === "ios" &&
        !file.isSimulator &&
        file.bundleId === bundle &&
        file.sha256 === info.sha256,
      "Cloud build verification failed before allocation.",
    );
    return file.id;
  }
  return { api, call, preflight, upload, screenshot };
}

export function element(rows, pattern, role) {
  const matches = rows.filter(
    (r) =>
      [r.label, r.text, r.name, r.identifier].some(
        (value) => value && pattern.test(value),
      ) &&
      (!role || role.test(r.type || r.role || "")) &&
      r.enabled !== false &&
      r.visible !== false,
  );
  return matches.length === 1 ? matches[0].ref : undefined;
}

export function answerViewport(rows) {
  const footer = rows
    .filter((row) =>
      /^(Continue|Skip for now)$/.test(row.label || row.text || row.name || ""),
    )
    .map((row) => row.coordinates)
    .find((rect) => rect?.width > 0 && rect.height > 0);
  if (!footer) return undefined;
  const scroll = rows
    .filter((row) => row.scrollable || /scrollview/i.test(row.type ?? ""))
    .map((row) => row.coordinates)
    .filter(
      (rect) =>
        rect?.width > 0 &&
        rect.height > 0 &&
        rect.y + rect.height <= footer.y + footer.height / 3 &&
        rect.y + rect.height >= footer.y - footer.height,
    )
    .sort((a, b) => b.y + b.height - a.y - a.height)[0];
  if (scroll) return scroll;
  return {
    x: footer.x,
    y: Math.max(0, footer.y - footer.height * 2.8),
    width: footer.width,
    height: footer.height * 2.7,
  };
}

// Build 5 omits some answer tiles from the iOS accessibility tree. The
// calibrated panel uses iOS points, while native captures are Retina pixels.
const trainingSteps = [
  { question: 1, answer: "6–8 yrs", scroll: 135, x: 110, y: 622 },
  { question: 2, answer: "Physical", scroll: -125, x: 109, y: 704 },
  { question: 3, answer: "Gross motor", scroll: 105, x: 110, y: 623 },
  { question: 5, answer: "3 · slow", scroll: 130, x: 209, y: 622 },
  { question: 6, answer: "No", scroll: -80, x: 110, y: 725 },
];

function questionNumber(rows) {
  for (const row of rows) {
    const match = (row.label || row.name || "").match(/^QUESTION (\d+) ·/i);
    if (match) return Number(match[1]);
  }
}

function trainingPoint(size, rows, step) {
  const footer = rows.find((row) => row.label === "Continue")?.coordinates;
  check(
    size?.width === 420 &&
      size.height === 912 &&
      size.scale === 3 &&
      footer?.y === 750 &&
      step.y < footer.y &&
      step.y > 585,
    "Expected the calibrated iPhone Air answer panel.",
  );
  return { x: step.x, y: step.y };
}

export function controls(call, device, signal) {
  async function send(name, args = {}) {
    signal.throwIfAborted();
    return call(name, { device, ...args });
  }
  async function swipe() {
    await send("swipe_on_screen", { direction: "up" });
  }
  async function screen() {
    const read = () => send("list_elements_on_screen", { format: "json" });
    const text = await read().catch(async (error) => {
      if (!/HTTP 50[234]/.test(error.message)) throw error;
      await sleep(900, undefined, { signal });
      return read();
    });
    return JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
  }
  async function find(pattern, role, scroll = false, action = true) {
    for (let i = 0; i < 6; i++) {
      await sleep(650, undefined, { signal });
      const rows = await screen();
      if (
        !action &&
        rows.some(
          (row) =>
            row.visible !== false &&
            (!role || role.test(row.type || row.role || "")) &&
            [row.label, row.text, row.name, row.identifier].some(
              (value) => value && pattern.test(value),
            ),
        )
      )
        return;
      const ref =
        element(rows, pattern, role) ??
        (!role && element(rows, pattern, /Button|Link|Cell/));
      if (ref) return ref;
      if (scroll && i > 0 && i < 5) await swipe();
    }
    throw new Error("No unique accessible control for " + pattern.source);
  }
  async function tap(pattern, scroll = false, role) {
    const ref = await find(pattern, role, scroll);
    await send("click_on_screen_at_coordinates", { ref });
  }
  async function bringIntoView() {
    await swipe();
    await sleep(700, undefined, { signal });
  }
  async function chooseAnswer(pattern) {
    const index = trainingSteps.findIndex((step) => pattern.test(step.answer));
    check(index >= 0, "Unknown Training answer.");
    const step = trainingSteps[index];
    const rows = await screen();
    const question = questionNumber(rows);
    check(
      question === step.question,
      "Expected Training question " + step.question + ", saw " + question,
    );
    const dimensions = JSON.parse(await send("get_screen_size")).device
      .screenSize;
    const point = trainingPoint(dimensions, rows, step);
    if (step.scroll) {
      await send("swipe_on_screen", {
        direction: step.scroll > 0 ? "up" : "down",
        x: 200,
        y: step.scroll > 0 ? 713 : 605,
        distance: Math.abs(step.scroll),
      });
      await sleep(800, undefined, { signal });
    }
    if (step.question === 6) {
      await send("swipe_on_screen", {
        direction: "up",
        x: 193,
        y: 703,
        distance: 15,
      });
      await sleep(800, undefined, { signal });
    }
    const current = await screen();
    check(
      questionNumber(current) === step.question,
      "Question changed before tapping.",
    );
    await send("click_on_screen_at_coordinates", point);
    await sleep(800, undefined, { signal });
    const next = questionNumber(await screen());
    check(
      next === step.question + 1,
      "Answer did not advance question " + step.question,
    );
    console.log("Verified question", step.question, "advanced to", next);
  }
  async function verifyPasswordField(pattern) {
    const fields = await screen();
    const secure = element(fields, pattern, /securetextfield|password/i);
    check(
      secure && fields.some((r) => r.ref === secure && r.focused === true),
      "Could not verify focus on the secure password field. No password sent.",
    );
  }
  async function fill(pattern, value, role, secureInput = false) {
    await tap(pattern, false, role);
    await sleep(350, undefined, { signal });
    if (secureInput) await verifyPasswordField(pattern);
    try {
      await send("fill_text", { text: value });
    } catch (error) {
      if (!secureInput || !/HTTP 50[234]/.test(error.message)) throw error;
      await verifyPasswordField(pattern);
      await send("fill_text", { text: value });
    }
  }
  return {
    tap,
    see: (pattern, role) => find(pattern, role, false, false),
    fill,
    bringIntoView,
    chooseAnswer,
    async openDeletionSettings() {
      for (let i = 0; i < 8; i++) {
        const rows = await screen();
        const review = rows.find(
          (row) =>
            row.label === "Review account deletion" && row.enabled !== false,
        );
        const box = review?.coordinates;
        if (
          box &&
          box.y >= 80 &&
          box.y + box.height <= 800 &&
          box.height > 20
        ) {
          await send("click_on_screen_at_coordinates", {
            x: Math.round(box.x + box.width / 2),
            y: Math.round(box.y + box.height / 2),
          });
          await sleep(650, undefined, { signal });
          if (
            (await screen()).some((row) =>
              /What deleting does|Delete your account\?/i.test(row.label ?? ""),
            )
          )
            return;
        }
        await send("swipe_on_screen", {
          direction: "up",
          x: 195,
          y: 720,
          distance: 470,
        });
        await sleep(450, undefined, { signal });
      }
      throw Error("Review account deletion could not be opened.");
    },
    async enterDescription(value) {
      const field = /^Describe the play event(?: |$)/i;
      const role = /textview|textfield|input/i;
      const rows = await screen();
      check(questionNumber(rows) === 8, "Expected final Training question.");
      const footer = rows.find(
        (row) => row.label === "Skip for now",
      )?.coordinates;
      const box = rows.find(
        (row) => role.test(row.type) && field.test(row.label),
      )?.coordinates;
      check(box && footer && box.y < footer.y, "Event field is not visible.");
      // The field extends behind the fixed footer. A center tap hits Skip for now.
      const visibleBottom = Math.min(box.y + box.height, footer.y - 10);
      check(visibleBottom - box.y >= 14, "Too little of the field is visible.");
      await send("click_on_screen_at_coordinates", {
        x: Math.round(box.x + box.width / 2),
        y: Math.round((box.y + visibleBottom) / 2),
      });
      await sleep(500, undefined, { signal });
      const isFocused = (rows) =>
        rows.filter(
          (row) => row.focused && role.test(row.type) && field.test(row.label),
        ).length === 1;
      const afterTap = await screen();
      if (!isFocused(afterTap)) {
        check(
          questionNumber(afterTap) === 8,
          "Unexpected screen after focusing the description.",
        );
        await send("swipe_on_screen", {
          direction: "up",
          x: 200,
          y: 704,
          distance: 110,
        });
        await sleep(700, undefined, { signal });
        const scrolled = await screen();
        const target = element(scrolled, field, role);
        const rect = scrolled.find((row) => row.ref === target)?.coordinates;
        check(
          target && rect && rect.y + rect.height / 2 < footer.y - 12,
          "Description still clipped.",
        );
        await send("click_on_screen_at_coordinates", { ref: target });
        await sleep(600, undefined, { signal });
        check(
          isFocused(await screen()),
          "Description field did not receive focus.",
        );
      }
      await send("fill_text", { text: value });
      await sleep(500, undefined, { signal });
      const filled = await screen();
      check(
        filled.some(
          (row) =>
            role.test(row.type) &&
            [row.label, row.value, row.text, row.name].some((item) =>
              item?.includes(value),
            ),
        ) && filled.some((row) => row.label === "Continue"),
        "Could not verify the written Training description.",
      );
    },
    async tryContinueObserver() {
      const rows = await screen();
      return rows.some((row) =>
        [row.label, row.text, row.name].includes("Who is observing?"),
      );
    },
  };
}

export async function walkthrough(ui, login, { settingsOnly = false } = {}) {
  const capture = (name) => ui.capture?.(name);
  const answer = (pattern) =>
    ui.chooseAnswer ? ui.chooseAnswer(pattern) : ui.tap(pattern, true);
  await ui.tap(/^Create account$/);
  await ui.see(/^Create your account$/);
  await ui.tap(/^Sign in$/, true);
  await ui.see(/^Welcome back$/);
  if (!login) return;
  await ui.fill(/^Email address$/i, login.email, /textfield|input/i);
  await ui.fill(
    /^Password$/i,
    login.password,
    /securetextfield|password/i,
    true,
  );
  await ui.tap(/^Sign in$/);
  if (settingsOnly) {
    await ui.see(/^Projects$/);
    return showDeletionSettings(ui);
  }
  if (ui.capture) {
    await ui.see(/^Projects$/);
    await capture("01-projects");
  }
  await ui.tap(
    /^Training, Practice every step · never in research exports,/,
    true,
  );
  await ui.tap(/^Practice garden,/, true);
  await ui.tap(/^Download [\d.,]+ [KM]B/i, true);
  if (ui.capture) {
    await ui.see(/^Ready offline$/i);
    await capture("02-offline-map");
  }
  await ui.tap(/^Set up this session$/, true);
  await ui.bringIntoView?.();
  await ui.tap(/^Start collection$/, true, /button/i);
  if (ui.bringIntoView) {
    await ui.see(/^Put the × on the play$/);
    await ui.tap(/^Zoom in to place$/, true).catch((error) => {
      if (!error.message.startsWith("No unique accessible control"))
        throw error;
    });
  }
  await capture("03-point-placement");
  await ui.tap(/^Place point here$/, true);
  await answer(/^6[–-]8 yrs$/);
  await answer(/^Physical$/);
  await answer(/^Gross motor$/);
  await ui.tap(/^Continue$/);
  await answer(/^3 · slow$/);
  await answer(/^No$/);
  if (!ui.tryContinueObserver || (await ui.tryContinueObserver())) {
    await ui.see(/^Who is observing\?/i);
    await capture("03b-observer");
    await ui.tap(/^Continue$/);
  }
  await ui.see(/^Describe the play event/i, /textview|textfield|input/i);
  await capture("03c-description");
  const description = "Training example: walking along the garden path.";
  if (ui.enterDescription) await ui.enterDescription(description);
  else
    await ui.fill(
      /^Describe the play event(?: |$)/,
      description,
      /textview|textfield|input/i,
    );
  await capture("03c-filled-description");
  await ui.tap(/^Continue$/);
  await capture("03d-form-result");
  await ui.see(/^Save on this device$/);
  if (ui.enterDescription) await ui.see(/7 of 8 answered/i);
  await capture("04-observation-review");
  if (!login.save) return;
  await ui.tap(/^Save on this device$/);
  await capture("04b-save-result");
  await ui.see(/Saved on this device/i);
  await capture("05-observation-saved");
  await ui.tap(/^Records on this device$/, true);
  await ui.see(/^Account(,|$)/i);
  await capture("05a-records");
  await showDeletionSettings(ui);
}

async function showDeletionSettings(ui) {
  await ui.tap(/^projects-account$|^Account(,|$)/i, false, /button|tab/i);
  await ui.capture?.("05b-account");
  if (ui.openDeletionSettings) await ui.openDeletionSettings();
  else await ui.tap(/^Review account deletion$/, true);
  await ui.capture?.("06a-settings");
  await ui.see(/What deleting does|Delete your account\?/i);
  await ui.capture?.("06-account-deletion-settings");
}

export function phone(cloud, sessionId, fileId, model) {
  const devices = "/sessions/" + sessionId + "/devices";
  async function allocation() {
    const { data } = await cloud.api(devices);
    check(data.length <= 1, "Unexpected additional device in the new session.");
    return data[0];
  }
  async function allocate(signal) {
    await cloud.call("allocate_device", {
      sessionId,
      fileId,
      platform: "ios",
      ...model,
      captureVideo: true,
      launchAfterInstall: false,
      waitSeconds: 0,
    });
    while (!signal.aborted) {
      const row = await allocation();
      check(
        row?.status !== "released",
        "Provider released the device before launch.",
      );
      if (row?.info?.serial && row.status === "in_use") return row.info.serial;
      await sleep(4000, undefined, { signal });
    }
    signal.throwIfAborted();
  }
  async function release(device) {
    // The allocation request may have reached the provider even after a network timeout.
    const deadline = Date.now() + 180000;
    let errors = 0;
    while (Date.now() < deadline && errors < 3) {
      try {
        if (!device) {
          const row = await allocation();
          if (row?.status === "released") return;
          if (!row && ++errors >= 3) break;
          device = row?.info?.serial;
        }
        if (device) {
          await cloud.api(
            devices + "/" + encodeURIComponent(device) + "/release",
            {},
          );
          console.log("iPhone released.");
          return;
        }
      } catch {
        errors++;
      }
      await sleep(2500);
    }
    throw new Error(
      "Release unconfirmed. Check this session in Mobile Next immediately: " +
        sessionId,
    );
  }
  return { allocate, release };
}

export async function withPhone(cloud, run) {
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  const timer = setTimeout(stop, (limit - 25) * 1000);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let device;
  try {
    device = await cloud.allocate(cancel.signal);
    cancel.signal.throwIfAborted();
    await run(device, cancel.signal);
  } finally {
    clearTimeout(timer);
    try {
      await cloud.release(device);
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
}

export async function download(cloud, id, dir) {
  const root = "/sessions/" + id;
  for (let i = 0; i < 24; i++) {
    const { data } = await cloud.api(root + "/recordings");
    const recording = data[0];
    check(
      data.length <= 1,
      "Multiple recordings. Select the correct one in Mobile Next.",
    );
    check(
      recording?.status !== "missing",
      "Provider could not save the recording.",
    );
    if (recording?.status === "ready") {
      const { url } = await cloud.api(
        root + "/artifacts/" + recording.id + "/download",
      );
      check(new URL(url).protocol === "https:", "Expected HTTPS download.");
      const res = await request(url, { redirect: "follow" }, 120000);
      const tmp = dir + "/capture.partial";
      await pipeline(
        res.body,
        createWriteStream(tmp, { flags: "wx", mode: 0o600 }),
      );
      const { streams, format } = JSON.parse(
        execFileSync("ffprobe", [
          "-v",
          "error",
          "-show_streams",
          "-show_format",
          "-of",
          "json",
          tmp,
        ]),
      );
      const video = streams.find((s) => s.codec_type === "video");
      check(
        video?.width > 0 && video.height > 0 && Number(format.duration) > 0,
        "No playable video.",
      );
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-xerror",
        "-i",
        tmp,
        "-map",
        "0:v:0",
        "-f",
        "null",
        "-",
      ]);
      const ext = format.format_name.includes("mp4") ? "mp4" : "mkv";
      const dest = dir + "/capture." + ext;
      await rename(tmp, dest);
      console.log(
        dest,
        video.width + "×" + video.height,
        format.duration + "s",
      );
      return;
    }
    await sleep(5000);
  }
  throw new Error("Video not ready. Retry --download " + id);
}

export async function runRecording(
  [mode, path, ...extra],
  readCredential = hidden,
) {
  if (!mode || mode === "--help") {
    console.log(usage);
    return;
  }
  check(
    [
      "--check",
      "--preflight",
      "--public",
      "--record",
      "--save-training",
      "--settings-only",
      "--download",
    ].includes(mode) &&
      path &&
      !extra.length,
    "Use --help for modes. Never pass credentials as arguments.",
  );
  for (const tool of ["ffmpeg", "ffprobe"]) execFileSync(tool, ["-version"]);
  let info;
  if (mode === "--download") {
    check(
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(path),
      "Expected a session UUID.",
    );
  } else {
    info = inspectIpa(path);
    console.log(
      bundle,
      info.version,
      "build",
      info.build,
      "SHA-256",
      info.sha256,
    );
    if (mode === "--check") return;
  }
  const token = await readCredential("Mobile Next API key");
  check(/^mob_[a-zA-Z0-9_-]+$/.test(token), "Expected a Mobile Next API key.");
  const cloud = provider(token);
  const base = resolve("outputs/mobile-review");
  if (mode === "--download") {
    await mkdir(base, { recursive: true, mode: 0o700 });
    return download(cloud, path, await mkdtemp(base + "/download-"));
  }
  const model = await cloud.preflight();
  if (mode === "--save-training")
    check(
      model.name === "Apple iPhone Air" && info.build === "5",
      "Expected iPhone Air and build 5.",
    );
  if (mode === "--preflight") return;
  const login =
    mode === "--public"
      ? null
      : {
          email: await readCredential("Demo email"),
          password: await readCredential("Demo password"),
          save: mode === "--save-training",
        };
  if (login)
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(login.email), "Invalid email.");
  await mkdir(base, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(base + "/run-");
  const fileId = await cloud.upload(path, info);
  check(
    assertBudget((await cloud.api("/billing/balance")).resources) >= 600,
    "Need 10 included minutes for recording and release.",
  );
  const { id } = await cloud.api("/sessions", {});
  check(id, "Session creation failed.");
  const manifest = { session: id, mode, model, info, completed: false };
  const save = () =>
    writeFile(
      dir + "/manifest.json",
      JSON.stringify(manifest, null, 2) + "\n",
      { mode: 0o600 },
    );
  await save();
  console.log(
    "Private output",
    dir,
    "\nRecovery: pnpm record:mobile --download",
    id,
  );
  let failure;
  try {
    await withPhone(phone(cloud, id, fileId, model), async (device, signal) => {
      await cloud.call("launch_app", { device, packageName: bundle });
      const ui = controls(cloud.call, device, signal);
      if (login?.save || mode === "--settings-only") {
        ui.capture = async (name) => {
          try {
            const png = await cloud.screenshot(device);
            await writeFile(dir + "/" + name + ".png", png, {
              mode: 0o600,
              flag: "wx",
            });
            console.log("Captured", name);
          } catch (error) {
            console.error("Screenshot skipped", name, safeMessage(error));
          }
        };
      }
      await walkthrough(ui, login, {
        settingsOnly: mode === "--settings-only",
      });
      await sleep(3000, undefined, { signal });
      manifest.completed = true;
    });
  } catch (error) {
    failure = error;
    console.error("Incomplete walkthrough.", safeMessage(error));
  }
  await save();
  if (failure) process.exitCode = 1;
  await download(cloud, id, dir);
}

// Never print provider bodies, signed links, accessibility dumps or credential inputs.
function safeMessage(e) {
  if (e.name === "AbortError")
    return "Interrupted or device time limit reached.";
  if (e instanceof SyntaxError || e instanceof TypeError || e.stderr)
    return "Unexpected provider response, local tool or network failure.";
  return e.message;
}
if (import.meta.main)
  runRecording(process.argv.slice(2)).catch((e) => {
    console.error(safeMessage(e));
    process.exitCode = 1;
  });
