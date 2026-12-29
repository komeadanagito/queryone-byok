//! Verifies that changing the heatmap never moves the dashboard.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const base = process.env.QUERYONE_TEST_CONSOLE;
test(
  "the rhythm card stays in place through rapid toggles and reduced motion",
  { skip: !base },
  async (t) => {
    const browser = await createRequire(import.meta.url)(
      "playwright",
    ).webkit.launch();
    t.after(() => browser.close());
    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1156, height: 721 },
    });
    p.setDefaultTimeout(8000);
    await p.goto(base + "/__byok-api__/#/");
    const card = p.locator("section").filter({ hasText: "使用节奏" }).last();
    await card.waitFor();
    assert.doesNotMatch(
      await card.innerText(),
      /悬停查看|起有记录|所选时间|近 12 个月/,
    );

    assert.match(await card.locator("header").innerText(), /少[\s\S]*多/);
    for (const width of [1156, 800]) {
      await p.setViewportSize({ width, height: 721 });
      await card.scrollIntoViewIfNeeded();
      await p.waitForTimeout(400);
      const positions = await card.evaluate(async (el) => {
        const frames = new Set(),
          buttons = el.querySelectorAll("header button");
        for (let i = 0; i < 44; i++) {
          if (i === 1 || i === 6 || i === 9) buttons[i === 6 ? 0 : 1].click();
          await new Promise(requestAnimationFrame);
          const { x, y, width, height } = el.getBoundingClientRect();
          frames.add([x, y, width, height].join(","));
        }
        return [...frames];
      });
      assert.equal(positions.length, 1, positions.join(" / "));
      assert.equal(
        await card.locator("[aria-hidden=false] span[aria-label]").count(),
        168,
      );
      const labels = card
        .locator("[aria-hidden=false] span[aria-label]")
        .first()
        .locator("xpath=../preceding-sibling::div[1]/span");
      const ticks = ["周一", "", "周三", "", "周五", "", "周日"];
      assert.deepEqual(await labels.allTextContents(), ticks);
      assert.match(
        await card
          .locator("[aria-hidden=false] span[aria-label]")
          .first()
          .getAttribute("aria-label"),
        /^周一/,
      );
      await p.emulateMedia({ reducedMotion: "reduce" });
      await card.getByText("按天", { exact: true }).click();
      assert.equal(
        await card.locator("[aria-hidden=false] button[aria-label]").count(),
        365,
      );
      assert.deepEqual(
        await card
          .locator("[aria-hidden=false] button[aria-label]")
          .first()
          .locator("xpath=../preceding-sibling::div[1]/span")
          .allTextContents(),
        ticks,
      );
      assert.equal(
        await card.evaluate(
          (el) =>
            el
              .getAnimations({ subtree: true })
              .filter((a) => a.transitionProperty === "opacity").length,
        ),
        0,
      );
      await p.emulateMedia({ reducedMotion: "no-preference" });
    }
  },
);

test(
  "each dashboard selector compresses and rebounds even on a short click",
  { skip: !base },
  async (t) => {
    const browser = await createRequire(import.meta.url)(
      "playwright",
    ).webkit.launch();
    t.after(() => browser.close());
    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1080, height: 720 },
    });
    await p.goto(base + "/__byok-api__/#/");
    for (const name of ["请求数", "项目", "按小时", "7 天"]) {
      const button = p.getByRole("button", { name, exact: true }).first();
      await button.scrollIntoViewIfNeeded({ timeout: 8000 });
      const scales = await button.evaluate(async (el) => {
        const thumb = el.parentElement.firstElementChild;
        // Sample in the page before a WebKit round trip can miss the first frames.
        el.click();
        const samples = [];
        for (let i = 0; i < 28; i++) {
          await new Promise(requestAnimationFrame);
          samples.push(parseFloat(getComputedStyle(thumb).scale));
        }
        return samples;
      });
      assert.ok(
        scales.some((v) => v < 0.99) && scales.some((v) => v > 1.01),
        name + " must spring",
      );
    }
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.getByRole("button", { name: "今天", exact: true }).click();
    assert.equal(
      await p
        .getByRole("button", { name: "今天", exact: true })
        .evaluate(
          (el) => el.parentElement.getAnimations({ subtree: true }).length,
        ),
      0,
    );
  },
);
