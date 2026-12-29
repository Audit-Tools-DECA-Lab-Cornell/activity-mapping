import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertBudget,
  answerViewport,
  controls,
  download,
  element,
  phone,
  withPhone,
  walkthrough,
  inspectIpa,
} from "./record-mobile.mjs";

test("scrolls inside the question panel below the map and above Continue", () => {
  const map = { x: 0, y: 120, width: 400, height: 310 };
  const questions = { x: 16, y: 550, width: 368, height: 155 };
  assert.deepEqual(
    answerViewport([
      { type: "XCUIElementTypeScrollView", coordinates: map },
      { scrollable: true, coordinates: questions },
      {
        label: "Continue",
        coordinates: { x: 170, y: 720, width: 205, height: 44 },
      },
    ]),
    questions,
  );
  assert.equal(
    answerViewport([{ scrollable: true, coordinates: map }]),
    undefined,
  );
  const fallback = answerViewport([
    { type: "XCUIElementTypeScrollView", coordinates: map },
    {
      label: "Continue",
      coordinates: { x: 170, y: 720, width: 205, height: 44 },
    },
  ]);
  assert.ok(fallback.y > map.y + map.height);
});

test("uses iOS points for Retina taps and checks the question actually advanced", async () => {
  for (const advance of [true, false]) {
    let tapped;
    const ui = controls(
      async (name, args) => {
        if (name === "get_screen_size")
          return JSON.stringify({
            device: { screenSize: { width: 420, height: 912, scale: 3 } },
          });
        if (name === "list_elements_on_screen")
          return JSON.stringify([
            {
              label:
                tapped && advance ? "QUESTION 2 · PLAY" : "QUESTION 1 · CHILD",
            },
            {
              label: "Continue",
              coordinates: { x: 156, y: 750, width: 247, height: 56 },
            },
          ]);
        if (name === "click_on_screen_at_coordinates") tapped = args;
      },
      "phone",
      new AbortController().signal,
    );
    const answer = ui.chooseAnswer(/^6[–-]8 yrs$/);
    if (advance) await answer;
    else await assert.rejects(answer, /did not advance/);
    assert.deepEqual(tapped, { device: "phone", x: 110, y: 622 });
  }
});

test("only proceeds with enough included time, including release margin", () => {
  for (const secondsRemaining of [0, 299, undefined, NaN]) {
    assert.throws(() =>
      assertBudget([{ resource: "mobile", secondsRemaining }]),
    );
  }
  assertBudget([{ resource: "mobile", secondsRemaining: 600 }]);
  assertBudget([{ resource: "mobile", secondsRemaining: 300 }]);
});

test("rejects a simulator bundle before upload", () => {
  assert.throws(() => inspectIpa("ActivityMapper.app"), /ipa/);
});

test("never sends a demo password when focus remains on the email field", async () => {
  const calls = [];
  const ui = controls(
    async (name) => {
      calls.push(name);
      return JSON.stringify([
        {
          ref: "@e8",
          label: "Password",
          type: "XCUIElementTypeSecureTextField",
        },
        {
          ref: "@e9",
          label: "Email address",
          type: "XCUIElementTypeTextField",
          focused: true,
        },
      ]);
    },
    "device",
    new AbortController().signal,
  );
  await assert.rejects(
    ui.fill(/^Password$/, "dummy", /securetextfield/i, true),
    /No password sent/,
  );
  assert.ok(!calls.includes("fill_text"));
});

test("matches controls by label and role, never guesses ambiguous targets", () => {
  const screen = [
    { ref: "@e1", label: "Sign in", type: "StaticText" },
    { ref: "@e2", label: "Sign in", type: "Button" },
    { ref: "@e3", label: "Password", type: "SecureTextField" },
  ];
  assert.equal(element(screen, /^Sign in$/, /button/i), "@e2");
  assert.equal(element(screen, /^Password$/, /secure/i), "@e3");
  assert.equal(element(screen, /Sign in/), undefined);
  assert.equal(element(screen, /delete/i), undefined);
});

test("rechecks secure field focus before retrying a failed password input", async () => {
  let reads = 0;
  let fills = 0;
  const ui = controls(
    async (name) => {
      if (name === "list_elements_on_screen") {
        reads++;
        return JSON.stringify([
          {
            ref: "@e8",
            label: "Password",
            type: "XCUIElementTypeSecureTextField",
            focused: reads < 3,
          },
        ]);
      }
      if (name === "fill_text") {
        fills++;
        throw new Error("Provider returned HTTP 502");
      }
    },
    "device",
    new AbortController().signal,
  );
  await assert.rejects(
    ui.fill(/^Password$/, "dummy", /securetextfield/i, true),
    /No password sent/,
  );
  assert.equal(fills, 1);
});

test("waits for the event text view even if the observer question is still visible", async () => {
  const events = [];
  let reads = 0;
  const ui = controls(
    async (name, args) => {
      if (name === "list_elements_on_screen") {
        reads++;
        if (reads === 1)
          return JSON.stringify([
            { ref: "@observer", label: "Who is observing?", type: "TextField" },
          ]);
        return JSON.stringify([
          {
            ref: "@title",
            label: "Describe the play event",
            type: "StaticText",
          },
          {
            ref: "@event",
            label:
              "Describe the play event Two children dragging a large branch",
            type: "TextView",
          },
        ]);
      }
      events.push([name, args]);
    },
    "phone",
    new AbortController().signal,
  );
  await ui.fill(
    /^Describe the play event(?: |$)/,
    "Training example.",
    /textview|textfield|input/i,
  );
  assert.deepEqual(events, [
    ["click_on_screen_at_coordinates", { device: "phone", ref: "@event" }],
    ["fill_text", { device: "phone", text: "Training example." }],
  ]);
});

test("releases exactly the selected phone even on a failed step", async () => {
  const events = [];
  const cloud = {
    allocate: async () => {
      events.push("allocate");
      return "serial";
    },
    release: async (id) => events.push("release " + id),
  };
  await assert.rejects(
    withPhone(cloud, async () => {
      throw new Error("bad screen");
    }),
    /bad screen/,
  );
  assert.deepEqual(events, ["allocate", "release serial"]);
});

test("public rehearsal never enters credentials or submits registration", async () => {
  const events = [];
  await walkthrough(
    { tap: async (r) => events.push(r.source), see: async () => {} },
    null,
  );
  assert.deepEqual(events, ["^Create account$", "^Sign in$"]);
});

test("authenticated tour reviews the observation before optionally saving, never deletes", async () => {
  for (const save of [true, false]) {
    const events = [];
    const driver = {
      tap: async (r) => events.push(r.source),
      see: async () => {},
      fill: async () => {},
      swipe: async () => {},
    };
    await walkthrough(driver, {
      email: "demo@example.invalid",
      password: "dummy",
      save,
    });
    assert.ok(events.some((x) => x.includes("Practice garden")));
    assert.equal(
      events.some((x) => x.includes("Save on this device")),
      save,
    );
    assert.equal(
      events.some((x) => x.includes("Review account deletion")),
      save,
    );
    assert.ok(!events.some((x) => x.includes("Delete account")));
  }
});

test("the description tap stays above Skip and requires verified text", async () => {
  let target;
  let value = "";
  const ui = controls(
    async (name, args) => {
      if (name === "list_elements_on_screen")
        return JSON.stringify([
          { label: "QUESTION 8 · RECORD" },
          {
            label: "Describe the play event " + value,
            type: "TextView",
            coordinates: { x: 18, y: 713, width: 384, height: 120 },
            focused: !!target,
          },
          {
            label: value ? "Continue" : "Skip for now",
            coordinates: { x: 156, y: 750, width: 247, height: 56 },
          },
        ]);
      if (name === "click_on_screen_at_coordinates") target = args;
      if (name === "fill_text") value = args.text;
    },
    "phone",
    new AbortController().signal,
  );
  await ui.enterDescription("Training example.");
  assert.deepEqual(target, { device: "phone", x: 210, y: 727 });
  assert.equal(value, "Training example.");
});

test("one recording request, launch controls and release use the same physical device", async () => {
  const calls = [];
  const cloud = {
    async call(name, args) {
      calls.push([name, args]);
      if (name === "list_elements_on_screen")
        return 'Found these elements on screen: [{"ref":"@e2","label":"Create account","type":"XCUIElementTypeButton"}]';
    },
    async api(path, body) {
      calls.push([path, body]);
      return { data: [{ status: "in_use", info: { serial: "iphone" } }] };
    },
  };
  const device = phone(cloud, "my-session", "file", {
    name: "Apple iPhone 17",
    version: "26.3.1",
  });
  await withPhone(device, async (serial, signal) => {
    await controls(cloud.call, serial, signal).tap(/^Create account$/);
  });
  assert.equal(calls[0][1].captureVideo, true);
  assert.equal(calls[0][1].launchAfterInstall, false);
  assert.equal(calls[0][1].sessionId, "my-session");
  assert.deepEqual(
    calls.map(([name]) => name),
    [
      "allocate_device",
      "/sessions/my-session/devices",
      "list_elements_on_screen",
      "click_on_screen_at_coordinates",
      "/sessions/my-session/devices/iphone/release",
    ],
  );
  assert.deepEqual(calls[3][1], { device: "iphone", ref: "@e2" });
});

test("lost allocation response still releases a provisioned phone without another allocation", async () => {
  const calls = [];
  const device = phone(
    {
      async call(name) {
        calls.push(name);
        throw new Error("network");
      },
      async api(path) {
        calls.push(path);
        return { data: [{ status: "in_use", info: { serial: "mine" } }] };
      },
    },
    "mine",
    "file",
    {},
  );
  await assert.rejects(withPhone(device, assert.fail), /network/);
  assert.deepEqual(calls, [
    "allocate_device",
    "/sessions/mine/devices",
    "/sessions/mine/devices/mine/release",
  ]);
});

test("download-only recovers a real MP4 and fully decodes it without allocating or sending auth to storage", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "review-test-"));
  const video = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=180x390:rate=12",
    "-t",
    "1",
    "-c:v",
    "libx264",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
    "pipe:1",
  ]);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://storage.invalid/test");
    assert.equal(opts.headers, undefined);
    return new Response(video);
  });
  const cloud = {
    async api(path) {
      if (path === "/sessions/sample/recordings")
        return { data: [{ status: "ready", id: "video" }] };
      assert.equal(path, "/sessions/sample/artifacts/video/download");
      return { url: "https://storage.invalid/test" };
    },
  };
  await download(cloud, "sample", dir);
  const path = join(dir, "capture.mp4");
  assert.deepEqual(await readFile(path), video);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("settings continuation never creates a second record or confirms deletion", async () => {
  const taps = [];
  const ui = {
    tap: async (pattern) => taps.push(pattern.source),
    see: async () => {},
    fill: async () => {},
  };
  await walkthrough(
    ui,
    { email: "demo@example.invalid", password: "sample", save: true },
    { settingsOnly: true },
  );
  assert.ok(taps.at(-2).includes("Account"));
  assert.equal(taps.at(-1), "^Review account deletion$");
  assert.ok(
    !taps.some((pattern) =>
      /Training|Save on this device|Delete account/.test(pattern),
    ),
  );
});
