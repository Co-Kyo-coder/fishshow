import { expect, type Page } from "@playwright/test";
import { mockDesktop, test } from "./desktop";

const click = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click();
const studio = (page: Page) =>
  page.getByRole("dialog", { name: "拍视频", exact: true });

test.beforeEach(async ({ page }) => {
  await mockDesktop(page);
  await page.addInitScript(() => {
    const t = (window as any).__test;
    Object.assign(t.ai, { configured: true, model: "studio-test" });
    const hit = {
      author: "海岛观察",
      publishedAt: Math.floor(Date.now() / 1000) - 90,
      duration: "04:05",
      cover: "",
    };
    Object.assign(t.defaults, {
      search_bili_videos: [
        { ...hit, bvid: "BV1xx411c7mD", title: "灯塔日落", views: 300 },
        { ...hit, bvid: "BV1xx411c7mE", title: "海上日出", views: 200 },
        { ...hit, bvid: "BV1xx411c7mF", title: "渔船归港", views: 100 },
      ],
      studio_voices: [{ id: "zh", name: "本地中文", language: "zh-CN" }],
      studio_script: {
        title: "今日海岛",
        scenes: [
          { source: 0, action: "wave", expression: "smile", text: "大家好。" },
          { source: 1, action: "point", expression: "focus", text: "看灯塔。" },
          {
            source: 2,
            action: "think",
            expression: "surprise",
            text: "船来了。",
          },
          { source: 0, action: "nod", expression: "calm", text: "再见。" },
        ],
      },
      studio_begin: "test-session",
      studio_finish: "D:/今日海岛.mp4",
      studio_cancel: null,
    });
    const api = (window as any).__TAURI_INTERNALS__;
    const invoke = api.invoke;
    t.frames = 0;
    t.spoken = [];
    api.invoke = async (cmd: string, args: any, options: any) => {
      if (cmd === "studio_speak") {
        t.spoken.push(args.text);
        const buffer = new ArrayBuffer(44 + 8000);
        const view = new DataView(buffer);
        for (const [i, s] of [
          [0, "RIFF"],
          [8, "WAVEfmt "],
          [36, "data"],
        ] as const)
          Array.from(s).forEach((ch, j) =>
            view.setUint8(i + j, ch.charCodeAt(0)),
          );
        for (const [i, n] of [
          [4, 8036],
          [16, 16],
          [24, 16000],
          [28, 32000],
          [40, 8000],
        ])
          view.setUint32(i, n, true);
        for (const [i, n] of [
          [20, 1],
          [22, 1],
          [32, 2],
          [34, 16],
        ])
          view.setUint16(i, n, true);
        return buffer;
      }
      if (cmd === "studio_frame" || cmd === "studio_audio") {
        if (
          options.headers["x-studio-id"] !== "test-session" ||
          !(args instanceof ArrayBuffer)
        )
          throw Error("成片传输格式不正确");
        if (cmd === "studio_audio") t.audio = args.byteLength;
        else {
          if (new DataView(args).getUint16(0) !== 0xffd8)
            throw Error("未收到 JPEG");
          t.frames++;
          if (t.failFrame) throw Error("编码失败");
        }
        return;
      }
      return invoke(cmd, args, options);
    };
  });
  await page.goto("/");
});

test("每日精选选片、AI 分镜、切换全部海岛角色、预演和导出带声音的成片", async ({
  page,
}) => {
  await page.getByLabel("订阅关键词").fill("海岛");
  await page.getByLabel("每天自动更新榜单").uncheck();
  await click(page, "保存并搜索");
  await expect(page.locator(".daily-index > button")).toHaveCount(3);
  await click(page, "多选");
  await expect(
    page.getByRole("button", { name: "拍视频", exact: true }),
  ).toBeDisabled();
  await page.getByLabel("选择视频 灯塔日落").check();
  await page.getByLabel("选择视频 渔船归港").check();
  await click(page, "拍视频");
  const ui = studio(page);
  await ui
    .getByLabel("拍摄需求")
    .fill("介绍两条海岛风光视频，给旅行者推荐拍摄时机。");
  await ui.getByLabel("视频内容 1").fill("从灯塔出发找日落。");
  await ui.getByLabel("视频内容 2").fill("跟拍码头渔船。");
  await ui.getByLabel("目标时长").selectOption("30");
  const cast = ui.getByRole("group", { name: "海岛主播", exact: true });
  await expect(cast.getByRole("button")).toHaveCount(13);
  const samples = new Set();
  for (const button of await cast.getByRole("button").all()) {
    await button.click();
    samples.add(
      await ui
        .getByLabel("演播室预览")
        .evaluate((c: HTMLCanvasElement) => c.toDataURL()),
    );
  }
  expect(samples.size).toEqual(13);
  await cast.getByRole("button", { name: "杏仁" }).click();
  for (const width of [390, 840, 1320]) {
    await page.setViewportSize({ width, height: width === 840 ? 600 : 860 });
    for (const box of [
      ui,
      ui.locator(".news-editor"),
      ui.locator(".news-stage"),
      page.locator(".video-list-controls"),
    ])
      expect(await box.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
        true,
      );
    if (process.env.FISHSHOW_SCREENSHOTS)
      await page.screenshot({ path: "test-results/studio-" + width + ".png" });
  }
  await click(page, "AI 生成剧本");
  await expect(ui.getByLabel("主播台词")).toHaveCount(4);
  const request = await page.evaluate(
    () =>
      (window as any).__test.requests.find(
        (r: any) => r.cmd === "studio_script",
      ).args,
  );
  expect(request.expectedRevision).toEqual(1);
  expect(request.request.sources).toEqual([
    { title: "灯塔日落", author: "海岛观察", content: "从灯塔出发找日落。" },
    { title: "渔船归港", author: "海岛观察", content: "跟拍码头渔船。" },
  ]);
  expect(request.request.seconds).toEqual(30);
  await ui.getByLabel("主播台词").nth(1).fill("向灯塔出发。");
  const action = ui.getByLabel("动作", { exact: true }).nth(1);
  const replay = ui.getByRole("button", { name: "重播动作" }).nth(1);
  await expect(action.locator("option")).toHaveCount(11);
  await action.selectOption({ label: "低头看稿" });
  await expect(replay).toHaveAttribute("data-replaying", "true");
  await ui.getByLabel("表情", { exact: true }).nth(1).selectOption("calm");
  await expect(replay).toHaveAttribute("data-replaying", "false");
  const time = await ui.getByLabel("预演进度").inputValue();
  await replay.click();
  await expect(replay).toHaveAttribute("data-replaying", "true");
  await expect(ui.getByLabel("预演进度")).toHaveValue(time);
  expect(await page.evaluate(() => (window as any).__test.spoken)).toEqual([]);
  await expect(ui.locator(".news-scene").nth(1)).toHaveAttribute(
    "data-current",
    "true",
  );
  if (process.env.FISHSHOW_SCREENSHOTS)
    await page.screenshot({ path: "test-results/studio-script.png" });
  await click(page, "预演全片");
  await expect(replay).toHaveAttribute("data-replaying", "false");
  await click(page, "暂停");
  await ui.getByLabel("主播台词").nth(1).fill("再看灯塔。");
  await click(page, "导出 MP4");
  await expect(ui.getByText(/已保存至/)).toBeVisible({ timeout: 15000 });
  const result = await page.evaluate(() => {
    const t = (window as any).__test;
    return { frames: t.frames, audio: t.audio, spoken: t.spoken };
  });
  expect(result.frames).toBe(48);
  expect(result.audio).toBe(48 * 4000);
  expect(result.spoken).toContain("向灯塔出发。");
  expect(result.spoken.slice(-4)).toEqual([
    "大家好。",
    "再看灯塔。",
    "船来了。",
    "再见。",
  ]);
});

test("全部视频读取已有字幕，设置 AI 往返保留需求，无声模板在导出失败后清理并保留剧本", async ({
  page,
}) => {
  await page.evaluate(() => {
    const t = (window as any).__test;
    t.ai.configured = false;
    t.failFrame = true;
    window.dispatchEvent(new Event("fishshow-ai-settings-saved"));
  });
  await click(page, "添加视频");
  const form = page.getByRole("dialog", { name: "添加视频" });
  await form.getByLabel("视频标题").fill("归港");
  await form
    .getByLabel("字幕或逐字稿")
    .fill("1\n00:00:00,000 --> 00:00:03,000\n渔民把船停靠在岸边。");
  await click(page, "保存素材");
  await click(page, "全部视频");
  await click(page, "多选");
  await page.getByLabel("选择视频 归港").check();
  await click(page, "拍视频");
  const ui = studio(page);
  await expect(ui.getByLabel("视频内容 1")).toHaveValue("渔民把船停靠在岸边。");
  await ui.getByLabel("拍摄需求").fill("做一集渔港报道");
  await click(page, "设置 AI");
  await click(page, "返回知识库");
  await expect(ui.getByLabel("拍摄需求")).toHaveValue("做一集渔港报道");
  await ui.getByLabel("显示字幕").uncheck();
  await ui.getByLabel("本机配音").selectOption("");
  await expect(ui.getByLabel("显示字幕")).toBeChecked();
  await click(page, "使用本地模板");
  await expect(ui.getByLabel("主播台词").nth(1)).toHaveValue(/渔民把船/);
  await expect(ui.getByLabel("动作", { exact: true }).nth(1)).toHaveValue(
    "read",
  );
  await click(page, "增加镜头");
  await expect(ui.getByRole("alert")).toContainText("填写");
  await ui.getByLabel("主播台词").nth(2).fill("港湾的故事。");
  await click(page, "导出 MP4");
  await expect(ui.getByRole("alert")).toContainText("编码失败");
  expect(
    await page.evaluate(() =>
      (window as any).__test.requests
        .filter(
          (r: any) => r.cmd.startsWith("studio_") && r.cmd !== "studio_voices",
        )
        .map((r: any) => r.cmd),
    ),
  ).toEqual(["studio_begin", "studio_cancel"]);
  await click(page, "关闭拍视频");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "退出拍视频？" })).toHaveCount(
    0,
  );
  await expect(ui.getByLabel("主播台词").nth(2)).toHaveValue("港湾的故事。");
});

test("海岛主播站稳双脚，手套独立悬浮，举手时身体两侧没有补画的胳膊", async ({
  page,
}) => {
  const failures = await page.evaluate(async () => {
    const path = "/src/studio/anchor.ts";
    const { createAnchor, anchorOrigin } = await import(path);
    const modelsPath = "/src/studio/islanders.json";
    const { default: cast } = await import(modelsPath);
    const paint = createAnchor();
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 136;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const result: string[] = [];
    for (const id of Object.keys(cast.models)) {
      let boots: Uint8ClampedArray | undefined;
      for (const action of ["idle", "wave", "point", "nod", "think"]) {
        ctx.clearRect(0, 0, 160, 136);
        paint(
          ctx,
          id,
          { source: 0, action, expression: "calm", text: "" },
          action === "idle" ? 0 : 1,
          0.95,
          4,
          0.4,
        );
        const { x, y } = anchorOrigin;
        const pixels = ctx.getImageData(0, 0, 160, 136).data;
        const alpha = (dx: number, dy: number) =>
          pixels[((y + dy) * 160 + x + dx) * 4 + 3];
        const soles = ctx.getImageData(x - 16, y - 8, 32, 13).data;
        boots ??= soles;
        if (
          !alpha(-7, 0) ||
          !alpha(7, 0) ||
          !boots.every((value, i) => soles[i] === value)
        )
          result.push(id + " " + action + " 双脚");
        // Sample clear space on either side of the torso and below a raised glove.
        const raised = action === "wave" || action === "point";
        if (
          !alpha(0, -27) ||
          !alpha(-28, -27) ||
          alpha(-18, -27) ||
          (action !== "think" && alpha(18, -27)) ||
          (action === "idle" && !alpha(28, -27)) ||
          (raised && (alpha(28, -27) || !alpha(42, -50)))
        )
          result.push(id + " " + action + " 手套");
      }
    }
    return result;
  });
  expect(failures).toEqual([]);
});

test("13 名主播在新动作的关键帧中都不会超出绘制范围", async ({ page }) => {
  const clipped = await page.evaluate(async () => {
    const path = "/src/studio/anchor.ts",
      models = "/src/studio/islanders.json";
    const { createAnchor } = await import(path);
    const { default: cast } = await import(models);
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 136;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const paint = createAnchor();
    const failures: string[] = [];
    const times = {
      read: [0.9, 2.4],
      look: [1],
      clap: [1],
      cheer: [0.47, 1.15],
      explain: [0.4, 1.1],
      bow: [0.8],
    };
    for (const id of Object.keys(cast.models))
      for (const [action, moments] of Object.entries(times))
        for (const t of moments) {
          ctx.clearRect(0, 0, 160, 136);
          paint(ctx, id, { action, expression: "calm" }, t, t, 5, 0.4);
          const data = new Uint32Array(
            ctx.getImageData(0, 0, 160, 136).data.buffer,
          );
          if (
            !data.some(Boolean) ||
            data.some(
              (pixel, i) =>
                pixel &&
                (i < 160 || i >= 160 * 135 || i % 160 === 0 || i % 160 === 159),
            )
          )
            failures.push(id + " " + action + " " + t);
        }
    return failures;
  });
  expect(clipped).toEqual([]);
});

test("主播以原始像素站在大屏前，脚底对齐站位，身高约 100 像素", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const anchorPath = "/src/studio/anchor.ts",
      renderPath = "/src/studio/renderer.ts",
      scriptPath = "/src/studio/script.ts";
    const setPath = "/src/studio/set.ts";
    const { createAnchor, anchorOrigin } = await import(anchorPath);
    const { pedestal, screen } = await import(setPath);
    const { renderer } = await import(renderPath);
    const { schedule, fps } = await import(scriptPath);
    const scene = {
      source: 0,
      action: "idle",
      expression: "calm",
      text: "大家好。",
    };
    const cut = schedule([scene], 1);
    const canvas = document.createElement("canvas");
    renderer(canvas)(cut, 0, "海岛快报", [], {
      host: "almond",
      dusk: false,
      pictures: false,
      subtitles: true,
    });

    // Frame zero of the silent cut uses a mouth opening of 0.3.
    const rig = document.createElement("canvas");
    rig.width = 160;
    rig.height = 136;
    const ctx = rig.getContext("2d")!;
    createAnchor()(ctx, "almond", scene, 0, 0, cut.frames / fps, 0.3);
    const expected = ctx.getImageData(0, 0, 160, 136).data;
    const x = pedestal.x - anchorOrigin.x,
      y = pedestal.y - anchorOrigin.y;
    const actual = canvas.getContext("2d")!.getImageData(x, y, 160, 136).data;
    let top = 136,
      bottom = 0,
      overlap = 0,
      changed = 0;
    for (let i = 0; i < expected.length; i += 4) {
      if (expected[i + 3] !== 255) continue;
      const row = Math.floor(i / 4 / 160),
        col = (i / 4) % 160;
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      if (
        x + col >= screen.x &&
        x + col < screen.x + screen.w &&
        y + row >= screen.y &&
        y + row < screen.y + screen.h
      )
        overlap++;
      if (
        actual[i] !== expected[i] ||
        actual[i + 1] !== expected[i + 1] ||
        actual[i + 2] !== expected[i + 2]
      )
        changed++;
    }
    return { height: bottom - top + 1, overlap, changed };
  });
  expect(result.height).toBeGreaterThanOrEqual(98);
  expect(result.height).toBeLessThanOrEqual(105);
  expect(result.overlap).toBeGreaterThan(0);
  expect(result.changed).toBe(0);
});

test("游戏渲染的舞台保留原色和轮廓，昼夜切换不影响巨幕素材", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const renderPath = "/src/studio/renderer.ts",
      setPath = "/src/studio/set.ts",
      scriptPath = "/src/studio/script.ts";
    const { renderer } = await import(renderPath);
    const { day, dusk } = await import(setPath);
    const { schedule } = await import(scriptPath);
    const canvas = document.createElement("canvas");
    const draw = renderer(canvas);
    const cut = schedule(
      [{ source: 1, action: "idle", expression: "calm", text: "大家好。" }],
      1,
    );
    const picture = new Image();
    picture.src = day.src;
    await picture.decode();
    function view(asset: HTMLImageElement, sunset: boolean) {
      draw(
        cut,
        0,
        "海岛快报",
        [{ title: "海湾", author: "", stills: [picture] }],
        {
          host: "almond",
          dusk: sunset,
          pictures: true,
          subtitles: true,
        },
      );
      const ctx = canvas.getContext("2d")!;
      const window = new Uint32Array(
        ctx.getImageData(24, 100, 88, 248).data.buffer,
      );
      const insert = ctx.getImageData(500, 90, 280, 300).data;
      // Compare against the game's actual colours in the left window, before
      // nearest-neighbour display scaling. Smoothing would invent new colours.
      ctx.drawImage(asset, 0, 0);
      const palette = new Set(
        new Uint32Array(ctx.getImageData(18, 75, 66, 186).data.buffer),
      );
      return {
        intact: window.every((pixel) => palette.has(pixel)),
        colourCount: new Set(window).size,
        ocean: window[3000],
        insert,
      };
    }
    const a = view(day, false),
      b = view(dusk, true);
    return {
      native: a.intact && b.intact,
      changed: a.ocean !== b.ocean,
      detail: Math.min(a.colourCount, b.colourCount),
      sameInsert: a.insert.every((v, i) => v === b.insert[i]),
    };
  });
  expect(result.native).toBe(true);
  expect(result.detail).toBeGreaterThan(64);
  expect(result.changed).toBe(true);
  expect(result.sameInsert).toBe(true);
});

test("大屏保留 16:9 素材，只有站在屏前的主播遮挡左下角一小块", async ({
  page,
}) => {
  const coverage = await page.evaluate(async () => {
    const renderPath = "/src/studio/renderer.ts",
      scriptPath = "/src/studio/script.ts";
    const { renderer } = await import(renderPath);
    const { schedule } = await import(scriptPath);
    const setPath = "/src/studio/set.ts";
    const { screen } = await import(setPath);
    const swatch = document.createElement("canvas");
    swatch.width = 320;
    swatch.height = 180;
    const paint = swatch.getContext("2d")!;
    paint.fillStyle = "#ff00ff";
    paint.fillRect(0, 0, 320, 180);
    const image = new Image();
    image.src = swatch.toDataURL();
    await image.decode();
    const canvas = document.createElement("canvas");
    const draw = renderer(canvas);
    const cut = schedule(
      [
        {
          source: 1,
          text: "灯塔旁边的小屋亮着灯，门口的花圃已经开花了。",
          action: "point",
          expression: "smile",
        },
      ],
      1,
    );
    draw(
      cut,
      40,
      "海岛快报",
      [{ title: "小屋", author: "杏仁", stills: [image] }],
      { host: "almond", dusk: false, pictures: true, subtitles: true },
    );
    const { x, y, w, h } = screen;
    const pixels = canvas.getContext("2d")!.getImageData(x, y, w, h).data;
    let covered = 0,
      outsideCorner = 0;
    for (let i = 0; i < pixels.length; i += 4)
      if (pixels[i] !== 255 || pixels[i + 1] !== 0 || pixels[i + 2] !== 255) {
        covered++;
        if ((i / 4) % w > w * 0.2 || Math.floor(i / 4 / w) < h * 0.8)
          outsideCorner++;
      }
    return {
      width: w,
      ratio: w / h,
      obscured: covered / (w * h),
      outsideCorner,
    };
  });
  expect(coverage.width).toBeGreaterThanOrEqual(960);
  expect(coverage.ratio).toBeCloseTo(16 / 9, 2);
  expect(coverage.obscured).toBeGreaterThan(0);
  expect(coverage.obscured).toBeLessThan(0.02);
  expect(coverage.outsideCorner).toBe(0);
});
