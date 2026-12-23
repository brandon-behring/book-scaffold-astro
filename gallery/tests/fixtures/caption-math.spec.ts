import { expect, test } from '@playwright/test';

/**
 * KaTeX draws some signs as SVG (a root, a wide hat, an arrow). In 5.3.0 the rule for a figure's own drawing also reached
 * the signs in its caption and left them no height, so `\sqrt{2n+1}` read as 2n+1. The TeX in the page was right all the
 * time; only the measured page shows the fault.
 */
test('a sign that KaTeX draws keeps its height in a caption', async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/caption-math/');
  const figure = page.locator('#fig-caption-math');
  await expect(figure.locator('figcaption .katex')).toHaveCount(4);

  const signs = await figure.locator('figcaption .katex svg').evaluateAll((list) =>
    list.map((sign) => ({
      height: sign.getBoundingClientRect().height,
      box: sign.parentElement!.getBoundingClientRect().height,
    })),
  );
  expect(signs.length).toBeGreaterThanOrEqual(3); // the root, the hat and the arrow
  for (const sign of signs) {
    expect(sign.box).toBeGreaterThan(3);
    expect(sign.height).toBeCloseTo(sign.box, 0);
  }
});

test("a figure's own picture still fits the column", async ({ page }) => {
  await page.goto('http://127.0.0.1:4173/caption-math/');
  const { picture, column, ratio } = await page.locator('#fig-caption-math').evaluate((figure) => {
    const box = figure.querySelector('img')!.getBoundingClientRect();
    return { picture: box.width, column: figure.getBoundingClientRect().width, ratio: box.width / box.height };
  });
  expect(picture).toBeLessThanOrEqual(column + 0.5);
  expect(ratio).toBeCloseTo(8, 1);
});
