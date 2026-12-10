import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Maximize2,
  X,
} from 'lucide-react';
import type {
  AgentExecutionReport,
  AgentScreenshotArtifact,
} from '../types/ide';

function computeShotDefectsCount(shot: AgentScreenshotArtifact): number {
  const teleDefects =
    (shot.telemetry.hasHorizontalOverflow ? 1 : 0) +
    shot.telemetry.overlappingElements.length +
    shot.telemetry.consoleErrors.length +
    shot.telemetry.pageErrors.length +
    shot.telemetry.failedRequests.length +
    shot.telemetry.brokenImages.length +
    (shot.telemetry.clippedTextCount > 0 ? 1 : 0);
  return Math.max(teleDefects, shot.visionInspection?.defects.length ?? 0);
}

export const ScreenshotCaptureStrip: React.FC<{
  screenshots: AgentScreenshotArtifact[];
  onSelectShot: (shot: AgentScreenshotArtifact) => void;
}> = ({ screenshots, onSelectShot }) => {
  if (!screenshots.length) return null;

  return (
    <div
      data-testid="agent-screenshots-strip"
      className="border-l-2 pl-2.5 py-0.5 space-y-1.5"
      style={{ borderColor: 'var(--hce-accent)' }}
    >
      <div
        className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider"
        style={{ color: 'var(--hce-text-muted)' }}
      >
        <Camera className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />
        <span>Captured UI Screenshots ({screenshots.length})</span>
      </div>

      <div className="flex flex-wrap gap-2.5">
        {screenshots.map((shot) => {
          const defectsCount = computeShotDefectsCount(shot);
          const isPassed =
            shot.visionInspection?.verdict === 'passed' ||
            (defectsCount === 0 && shot.visionInspection?.verdict !== 'defects_found');
          const hasFailure =
            shot.visionInspection?.verdict === 'defects_found' || defectsCount > 0;

          return (
            <button
              key={shot.shotId}
              type="button"
              onClick={() => onSelectShot(shot)}
              data-testid={`screenshot-thumb-${shot.shotId}`}
              aria-label={`Inspect ${shot.label} screenshot (${shot.viewportLabel} ${shot.width}x${shot.height})`}
              className="group text-left focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--hce-accent)]"
            >
              <div
                className="relative w-32 h-20 overflow-hidden border transition-opacity group-hover:opacity-90"
                style={{
                  borderColor: hasFailure ? 'var(--hce-danger)' : 'var(--hce-border)',
                  backgroundColor: 'var(--hce-chrome)',
                }}
              >
                <img
                  src={shot.url}
                  alt={`${shot.label} (${shot.viewportLabel})`}
                  loading="lazy"
                  className="w-full h-full object-cover object-top"
                />
                <span
                  className="absolute bottom-1 right-1 p-0.5 rounded opacity-0 group-hover:opacity-100 transition-opacity"
                  style={{ backgroundColor: 'rgba(0,0,0,0.65)', color: '#ffffff' }}
                >
                  <Maximize2 className="w-2.5 h-2.5" />
                </span>
              </div>
              <div className="mt-1 w-32 space-y-0.5">
                <div className="text-[10px] font-medium truncate" style={{ color: 'var(--hce-text)' }}>
                  {shot.viewportLabel} · {shot.width}×{shot.height}
                </div>
                <div
                  className="flex items-center gap-1 text-[10px] truncate"
                  style={{
                    color: hasFailure
                      ? 'var(--hce-danger)'
                      : isPassed
                        ? 'var(--hce-success)'
                        : 'var(--hce-text-muted)',
                  }}
                >
                  {hasFailure ? (
                    <>
                      <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                      <span>{defectsCount} defect{defectsCount === 1 ? '' : 's'}</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                      <span>
                        {shot.visionInspection?.inspected ? 'Vision Passed' : 'DOM Clean'}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const ExecutionReportDisclosure: React.FC<{
  report: AgentExecutionReport;
}> = ({ report }) => {
  return (
    <details
      data-testid="agent-execution-report"
      className="border-l-2 pl-2.5 py-0.5 text-[11px]"
      style={{
        borderColor: report.outstandingIssues.length > 0 ? 'var(--hce-danger)' : 'var(--hce-border)',
        color: 'var(--hce-text-muted)',
      }}
    >
      <summary className="cursor-pointer font-medium select-none inline-flex items-center gap-1.5">
        <ClipboardCheck className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
        <span style={{ color: 'var(--hce-text)' }}>
          Verified Engineering Report · {report.filesCreated.length + report.filesModified.length} file(s),{' '}
          {report.testsPerformed.length} test(s), {report.screenshotsCount} screenshot(s)
        </span>
      </summary>

      <div className="mt-2 space-y-2 text-[10px] leading-relaxed">
        {report.completedStages.length > 0 && (
          <div>
            <span className="font-semibold" style={{ color: 'var(--hce-text)' }}>
              Milestones:{' '}
            </span>
            <span className="font-mono-code">{report.completedStages.join(' → ')}</span>
          </div>
        )}

        {(report.filesCreated.length > 0 || report.filesModified.length > 0 || report.filesDeleted.length > 0) && (
          <div className="space-y-0.5">
            <div className="font-semibold" style={{ color: 'var(--hce-text)' }}>
              Workspace Changes
            </div>
            <ul className="space-y-0.5 font-mono-code">
              {report.filesCreated.map((f) => (
                <li key={`c-${f.path}`} className="truncate">
                  <span style={{ color: 'var(--hce-success)' }}>+ {f.path}</span>
                  {f.purpose ? ` — ${f.purpose}` : ''}
                </li>
              ))}
              {report.filesModified.map((f) => (
                <li key={`m-${f.path}`} className="truncate">
                  <span style={{ color: 'var(--hce-accent)' }}>~ {f.path}</span>
                  {f.change ? ` — ${f.change}` : ''}
                </li>
              ))}
              {report.filesDeleted.map((f) => (
                <li key={`d-${f.path}`} className="truncate">
                  <span style={{ color: 'var(--hce-danger)' }}>- {f.path}</span>
                  {f.reason ? ` — ${f.reason}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}

        {report.commandsExecuted.length > 0 && (
          <div className="space-y-0.5">
            <div className="font-semibold" style={{ color: 'var(--hce-text)' }}>
              Commands Executed ({report.commandsExecuted.length})
            </div>
            <ul className="space-y-0.5 font-mono-code">
              {report.commandsExecuted.slice(-6).map((c, idx) => (
                <li key={`${c.timestamp}-${idx}`} className="truncate">
                  <span style={{ color: c.exitCode === 0 ? 'var(--hce-success)' : 'var(--hce-danger)' }}>
                    [{c.exitCode === 0 ? 'OK' : `EXIT ${c.exitCode}`}]
                  </span>{' '}
                  {c.command}
                </li>
              ))}
            </ul>
          </div>
        )}

        {report.testsPerformed.length > 0 && (
          <div className="space-y-0.5">
            <div className="font-semibold" style={{ color: 'var(--hce-text)' }}>
              Tests Performed ({report.testsPerformed.length})
            </div>
            <ul className="space-y-0.5 font-mono-code">
              {report.testsPerformed.map((t, idx) => (
                <li key={`${t.timestamp}-${idx}`} className="truncate">
                  <span style={{ color: t.passed ? 'var(--hce-success)' : 'var(--hce-danger)' }}>
                    [{t.passed ? 'PASS' : 'FAIL'}]
                  </span>{' '}
                  {t.command}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div>
          <span className="font-semibold" style={{ color: 'var(--hce-text)' }}>
            Visual QA &amp; Recovery:{' '}
          </span>
          <span>
            {report.screenshotsCount} capture(s), {report.visionInspectionsCount} vision inspection(s),{' '}
            {report.errorsRecovered} error(s) recovered
          </span>
        </div>

        {report.outstandingIssues.length > 0 && (
          <div className="space-y-0.5" style={{ color: 'var(--hce-danger)' }}>
            <div className="font-semibold">Outstanding Issues</div>
            <ul className="space-y-0.5 font-mono-code">
              {report.outstandingIssues.map((issue, idx) => (
                <li key={idx} className="break-words">
                  • {issue}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
};

export const ScreenshotLightboxModal: React.FC<{
  shot: AgentScreenshotArtifact;
  allScreenshots: AgentScreenshotArtifact[];
  onClose: () => void;
}> = ({ shot, allScreenshots, onClose }) => {
  const previousShot = shot.previousShotId
    ? allScreenshots.find((s) => s.shotId === shot.previousShotId)
    : undefined;
  const [showBefore, setShowBefore] = useState(false);

  useEffect(() => {
    setShowBefore(false);
  }, [shot.shotId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const activeShot = showBefore && previousShot ? previousShot : shot;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Screenshot inspection: ${activeShot.label}`}
      data-testid="screenshot-lightbox-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.78)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden border"
        style={{
          backgroundColor: 'var(--hce-surface)',
          borderColor: 'var(--hce-border)',
          color: 'var(--hce-text)',
        }}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-chrome)' }}
        >
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate">
              {activeShot.label} ({activeShot.viewportLabel} · {activeShot.width}×{activeShot.height})
            </div>
            <div className="text-[10px] font-mono-code truncate" style={{ color: 'var(--hce-text-muted)' }}>
              {activeShot.entryPath} · Captured {new Date(activeShot.capturedAt).toLocaleTimeString()}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {previousShot && (
              <button
                type="button"
                onClick={() => setShowBefore((v) => !v)}
                className="px-2.5 py-1 border text-[11px] font-medium flex items-center gap-1.5 hover:bg-[var(--hce-surface-hover)]"
                style={{
                  borderColor: 'var(--hce-accent)',
                  color: 'var(--hce-accent)',
                }}
              >
                <ArrowLeftRight className="w-3 h-3" />
                <span>{showBefore ? 'Viewing Before (Switch to After)' : 'Compare Before / After'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close screenshot preview"
              className="p-1.5 hover:bg-[var(--hce-surface-hover)]"
              style={{ color: 'var(--hce-text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-auto p-4 space-y-4">
          <div
            className="flex justify-center border p-2"
            style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-bg)' }}
          >
            <img
              src={activeShot.url}
              alt={activeShot.label}
              className="max-h-[58vh] w-auto object-contain"
            />
          </div>

          <div className="border-l-2 pl-3 space-y-2 text-xs" style={{ borderColor: 'var(--hce-border)' }}>
            <div className="font-mono-code text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
              Overflow: {activeShot.telemetry.horizontalOverflowPx}px · Overlaps:{' '}
              {activeShot.telemetry.overlappingElements.length} · Console errors:{' '}
              {activeShot.telemetry.consoleErrors.length} · Page errors:{' '}
              {activeShot.telemetry.pageErrors.length} · Broken images:{' '}
              {activeShot.telemetry.brokenImages.length}
            </div>

            {activeShot.visionInspection && (
              <div className="space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <span>Vision Verdict: {activeShot.visionInspection.verdict}</span>
                  {activeShot.visionInspection.modelUsed && (
                    <span className="font-normal text-[10px]" style={{ color: 'var(--hce-text-muted)' }}>
                      ({activeShot.visionInspection.modelUsed})
                    </span>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
                  {activeShot.visionInspection.summary}
                </p>
                {activeShot.visionInspection.defects.length > 0 && (
                  <ul className="space-y-0.5 text-[11px]" style={{ color: 'var(--hce-danger)' }}>
                    {activeShot.visionInspection.defects.map((d, i) => (
                      <li key={i}>• {d}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
