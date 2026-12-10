import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoogleGenAI } from '@google/genai';
import { launchWorkspaceApplication, shutdownAllLaunchedApps } from './appLauncher.ts';
import { verifyScopedToken } from './security.ts';
import {
  captureApplicationScreenshot,
  captureResponsiveSuite,
  compareScreenshotsWithVision,
  deriveTelemetryDefects,
  getCapturedScreenshot,
  inspectPageElement,
  inspectScreenshotWithVision,
} from './uiSnapshot.ts';

test('appLauncher + uiSnapshot Playwright flow detects overflow/overlap defects, verifies element geometry, and confirms fix after re-capture', async () => {
  const brokenHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Broken Demo UI</title>
  <style>
    body { margin: 0; font-family: sans-serif; }
    .hero-wide { width: 980px; background: #1e293b; color: white; padding: 24px; }
    .overlap-wrap { position: relative; height: 120px; }
    .btn-a { position: absolute; left: 20px; top: 20px; width: 160px; height: 48px; }
    .btn-b { position: absolute; left: 40px; top: 30px; width: 160px; height: 48px; }
  </style>
</head>
<body>
  <div class="hero-wide"><h1>University Portal</h1></div>
  <div class="overlap-wrap">
    <button class="btn-a">Enroll</button>
    <button class="btn-b">Courses</button>
  </div>
  <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=" />
</body>
</html>`;

  const sid = 'test-sid-visual-e';
  const launch1 = await launchWorkspaceApplication({
    ownerSid: sid,
    sandboxSessionId: 'sbx-visual-test',
    workspaceName: 'broken-ui-app',
    filesMap: new Map([['index.html', brokenHtml]]),
    folders: [],
  });

  assert.equal(launch1.ok, true);
  assert.ok(launch1.url);
  assert.ok(launch1.appSessionId);

  try {
    // Capture mobile viewport -> must detect horizontal overflow and overlapping buttons
    const beforeShot = await captureApplicationScreenshot({
      ownerSid: sid,
      targetUrl: launch1.url,
      viewportWidth: 390,
      viewportHeight: 844,
      viewportLabel: 'mobile',
      fullPage: true,
      label: 'Before fix mobile',
    });

    assert.equal(beforeShot.captured, true);
    assert.ok(beforeShot.artifact);
    assert.ok(beforeShot.pngBuffer && beforeShot.pngBuffer.length > 500);
    assert.equal(beforeShot.telemetry.mode, 'playwright');
    assert.equal(beforeShot.telemetry.hasHorizontalOverflow, true);
    assert.ok(beforeShot.telemetry.horizontalOverflowPx > 400);
    assert.ok(beforeShot.telemetry.overlappingElements.length >= 1);
    assert.equal(beforeShot.telemetry.missingAltImages, 1);

    const defects = deriveTelemetryDefects(beforeShot.telemetry);
    assert.ok(defects.some((d) => d.includes('Horizontal overflow')));
    assert.ok(defects.some((d) => d.includes('Overlapping UI elements')));

    // Verify scoped token extracted from artifact.url works cleanly
    const tokenParam = new URL(`http://localhost${beforeShot.artifact!.url}`).searchParams.get('token');
    const verifiedToken = verifyScopedToken(tokenParam, 'screenshot');
    assert.ok(verifiedToken);
    assert.equal(verifiedToken.sid, sid);
    assert.equal(verifiedToken.shotId, beforeShot.artifact!.shotId);
    assert.ok(getCapturedScreenshot(beforeShot.artifact!.shotId));

    // Verify element inspection returns computed styles and overflow flag
    const elemCheck = await inspectPageElement({
      selector: '.hero-wide',
      targetUrl: launch1.url,
      viewportWidth: 390,
      viewportHeight: 844,
    });
    assert.equal(elemCheck.ok, true);
    assert.equal(elemCheck.info?.foundCount, 1);
    assert.equal(elemCheck.info?.matches[0].overflowsViewport, true);

    // Inspect without API key reports honest unavailability while surfacing DOM defects
    const noKeyVision = await inspectScreenshotWithVision({
      shotId: beforeShot.artifact!.shotId,
      ownerSid: sid,
      aiClient: null,
    });
    assert.equal(noKeyVision.ok, false);
    assert.equal(noKeyVision.inspection.verdict, 'defects_found');
    assert.ok(noKeyVision.inspection.defects.length >= 2);

    // Now fix the HTML/CSS, relaunch, recapture responsive suite, and inspect/compare
    const fixedHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Fixed Demo UI</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: sans-serif; padding: 16px; }
    .hero-wide { width: 100%; max-width: 960px; background: #1e293b; color: white; padding: 24px; }
    .overlap-wrap { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 16px; }
    .btn-a, .btn-b { padding: 12px 18px; }
  </style>
</head>
<body>
  <header class="hero-wide"><h1>University Portal</h1></header>
  <main class="overlap-wrap">
    <button class="btn-a">Enroll</button>
    <button class="btn-b">Courses</button>
  </main>
  <img alt="Campus emblem" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=" />
</body>
</html>`;

    const launch2 = await launchWorkspaceApplication({
      ownerSid: sid,
      sandboxSessionId: 'sbx-visual-test',
      workspaceName: 'fixed-ui-app',
      filesMap: new Map([['index.html', fixedHtml]]),
      folders: [],
    });
    assert.equal(launch2.ok, true);

    const suite = await captureResponsiveSuite({
      ownerSid: sid,
      targetUrl: launch2.url,
      fullPage: true,
      labelPrefix: 'After fix',
    });
    assert.equal(suite.ok, true);
    assert.equal(suite.captures.length, 3);
    for (const cap of suite.captures) {
      assert.equal(cap.captured, true);
      assert.equal(cap.telemetry.hasHorizontalOverflow, false);
      assert.equal(cap.telemetry.overlappingElements.length, 0);
      assert.equal(cap.telemetry.pageErrors.length, 0);
    }

    const mobileAfter = suite.captures.find((c) => c.artifact?.viewportLabel === 'mobile')!;
    assert.ok(mobileAfter?.artifact);

    // Mock Gemini client returning crisp JSON vision verdict verifying PNG bytes are transmitted
    let sawPngInlineData = false;
    const mockAiClient = {
      models: {
        generateContent: async (req: { contents?: Array<{ parts?: Array<Record<string, unknown>> }> }) => {
          const firstTurnParts = req.contents?.[0]?.parts ?? [];
          sawPngInlineData = firstTurnParts.some(
            (p) =>
              Boolean(p.inlineData) &&
              (p.inlineData as { mimeType?: string }).mimeType === 'image/png'
          );
          return {
            text: JSON.stringify({
              improved: true,
              verdict: 'passed',
              summary: 'Layout stacks cleanly at 390x844 with zero overlap and legible buttons.',
              defects: [],
              remainingDefects: [],
              recommendedFixes: [],
            }),
          };
        },
      },
    } as unknown as GoogleGenAI;

    const visionRes = await inspectScreenshotWithVision({
      shotId: mobileAfter.artifact!.shotId,
      ownerSid: sid,
      aiClient: mockAiClient,
    });
    assert.equal(sawPngInlineData, true);
    assert.equal(visionRes.ok, true);
    assert.equal(visionRes.inspection.verdict, 'passed');

    const cmpRes = await compareScreenshotsWithVision({
      beforeShotId: beforeShot.artifact!.shotId,
      afterShotId: mobileAfter.artifact!.shotId,
      ownerSid: sid,
      goal: 'Eliminate horizontal overflow and button overlap',
      aiClient: mockAiClient,
    });
    assert.equal(cmpRes.ok, true);
    assert.equal(cmpRes.improved, true);
    assert.equal(cmpRes.telemetryDelta.overflowAfterPx, 0);
    assert.equal(cmpRes.telemetryDelta.overlapsAfter, 0);
  } finally {
    await shutdownAllLaunchedApps();
  }
});
