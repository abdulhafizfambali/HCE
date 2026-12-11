import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FileCode2,
  FileMinus2,
  FilePlus2,
  FolderPlus,
  Hammer,
  ListTree,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type {
  AgentChangedFileSummary,
  AgentExecutionEvent,
  AgentExecutionReport,
  AgentProgressUpdate,
  AgentProposal,
  AgentScreenshotArtifact,
} from '../types/ide';
import {
  findProposalForFileRef,
  groupExecutionEvents,
} from '../utils/buildModePresentation';
import {
  ExecutionReportDisclosure,
  ScreenshotCaptureStrip,
} from './AgentVerificationViews';

export const BuildProgressTimeline: React.FC<{
  updates: AgentProgressUpdate[];
  title?: string;
}> = ({ updates, title = 'Progress Updates' }) => {
  if (!updates || updates.length === 0) return null;

  return (
    <div
      data-testid="build-progress-timeline"
      className="rounded border px-2.5 py-2 space-y-1.5"
      style={{
        backgroundColor: 'var(--hce-bg)',
        borderColor: 'var(--hce-border)',
      }}
    >
      <div
        className="text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1.5"
        style={{ color: 'var(--hce-text-muted)' }}
      >
        <Activity className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />
        <span>{title}</span>
      </div>
      <ul className="space-y-1">
        {updates.map((upd) => (
          <li
            key={upd.id}
            className="flex items-start gap-2 text-[11px] leading-snug"
            style={{ color: 'var(--hce-text)' }}
          >
            <span
              className="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                backgroundColor:
                  upd.phase === 'diagnosing'
                    ? 'var(--hce-danger)'
                    : upd.phase === 'verifying' || upd.phase === 'summary'
                      ? 'var(--hce-success)'
                      : 'var(--hce-accent)',
              }}
            />
            <span className="flex-1 min-w-0">{upd.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};

function renderFileActionIcon(action: AgentChangedFileSummary['action']) {
  if (action === 'create') {
    return <FilePlus2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-success)' }} />;
  }
  if (action === 'delete' || action === 'delete_bulk') {
    return <FileMinus2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-danger)' }} />;
  }
  if (action === 'create_folder') {
    return <FolderPlus className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
  }
  return <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
}

export const ChangedFilesSummaryCard: React.FC<{
  items: AgentChangedFileSummary[];
  proposals?: AgentProposal[];
  onInspectProposalDiff: (proposal: AgentProposal) => void;
}> = ({ items, proposals, onInspectProposalDiff }) => {
  const [showAll, setShowAll] = useState(false);

  if (!items || items.length === 0) return null;

  const INITIAL_VISIBLE = 6;
  const visibleItems = showAll ? items : items.slice(0, INITIAL_VISIBLE);
  const hiddenCount = Math.max(0, items.length - visibleItems.length);
  const totalAdditions = items.reduce((acc, item) => acc + item.additions, 0);
  const totalDeletions = items.reduce((acc, item) => acc + item.deletions, 0);

  return (
    <div
      data-testid="changed-files-summary-card"
      className="rounded border overflow-hidden text-xs"
      style={{
        backgroundColor: 'var(--hce-bg)',
        borderColor: 'var(--hce-border)',
      }}
    >
      <div
        className="px-2.5 py-1.5 border-b flex items-center justify-between gap-2"
        style={{
          backgroundColor: 'var(--hce-chrome)',
          borderColor: 'var(--hce-border)',
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
          <span className="font-semibold text-[11px] truncate">
            Changed Files ({items.length})
          </span>
        </div>
        {(totalAdditions > 0 || totalDeletions > 0) && (
          <div className="font-mono-code text-[10px] shrink-0 flex items-center gap-1.5">
            {totalAdditions > 0 && (
              <span style={{ color: 'var(--hce-success)' }}>+{totalAdditions}</span>
            )}
            {totalDeletions > 0 && (
              <span style={{ color: 'var(--hce-danger)' }}>-{totalDeletions}</span>
            )}
          </div>
        )}
      </div>

      <div className="divide-y" style={{ borderColor: 'var(--hce-border)' }}>
        {visibleItems.map((item, idx) => {
          const matchingProposal = findProposalForFileRef(proposals, {
            proposalId: item.proposalId,
            path: item.path,
          });
          const statusLabel =
            item.status === 'applied'
              ? 'Applied'
              : item.status === 'rejected'
                ? 'Discarded'
                : item.status === 'failed'
                  ? 'Failed'
                  : 'Pending';

          return (
            <div
              key={`${item.path}-${item.action}-${idx}`}
              className="px-2.5 py-1.5 flex items-center justify-between gap-2"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  {renderFileActionIcon(item.action)}
                  <span
                    className="font-mono-code text-[11px] font-medium truncate"
                    title={item.newPath ? `${item.path} -> ${item.newPath}` : item.path}
                  >
                    {item.newPath ? `${item.path} -> ${item.newPath}` : item.path}
                  </span>
                  {(item.additions > 0 || item.deletions > 0) && (
                    <span className="font-mono-code text-[10px] shrink-0 flex items-center gap-1">
                      {item.additions > 0 && (
                        <span style={{ color: 'var(--hce-success)' }}>+{item.additions}</span>
                      )}
                      {item.deletions > 0 && (
                        <span style={{ color: 'var(--hce-danger)' }}>-{item.deletions}</span>
                      )}
                    </span>
                  )}
                </div>
                {item.purpose && (
                  <div
                    className="text-[10px] truncate pl-5"
                    style={{ color: 'var(--hce-text-muted)' }}
                    title={item.purpose}
                  >
                    {item.purpose}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className="text-[10px] font-medium px-1.5 py-0.5 rounded border"
                  style={{
                    borderColor: 'var(--hce-border)',
                    color:
                      item.status === 'applied'
                        ? 'var(--hce-success)'
                        : item.status === 'failed' || item.status === 'rejected'
                          ? 'var(--hce-danger)'
                          : 'var(--hce-text-muted)',
                  }}
                >
                  {statusLabel}
                </span>
                {matchingProposal && (
                  <button
                    type="button"
                    onClick={() => onInspectProposalDiff(matchingProposal)}
                    title={`Inspect full diff for ${item.path}`}
                    className="px-1.5 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 hover:bg-[var(--hce-surface-hover)]"
                    style={{
                      borderColor: 'var(--hce-border)',
                      color: 'var(--hce-text-muted)',
                    }}
                  >
                    <Eye className="w-3 h-3" />
                    <span>Diff</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {items.length > INITIAL_VISIBLE && (
        <div
          className="px-2.5 py-1 border-t flex items-center justify-between text-[10px]"
          style={{
            borderColor: 'var(--hce-border)',
            backgroundColor: 'var(--hce-chrome)',
          }}
        >
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="font-medium hover:underline"
            style={{ color: 'var(--hce-accent)' }}
          >
            {showAll
              ? 'Show fewer files'
              : `Show all ${items.length} changed files (+${hiddenCount} more)`}
          </button>
        </div>
      )}
    </div>
  );
};

function renderEventStatusBadge(status: AgentExecutionEvent['status']) {
  if (status === 'success') {
    return <CheckCircle2 className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-success)' }} />;
  }
  if (status === 'error') {
    return <XCircle className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-danger)' }} />;
  }
  if (status === 'pending_approval') {
    return <AlertTriangle className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
  }
  return <Clock className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />;
}

function renderEventCategoryIcon(category: AgentExecutionEvent['category']) {
  switch (category) {
    case 'file':
      return <FileCode2 className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
    case 'command':
      return <Terminal className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
    case 'test':
    case 'build':
      return <Hammer className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
    case 'diagnostic':
      return <Wrench className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-danger)' }} />;
    case 'screenshot':
      return <Eye className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />;
    default:
      return <ListTree className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />;
  }
}

const ExecutionEventRow: React.FC<{
  event: AgentExecutionEvent;
  proposals?: AgentProposal[];
  onInspectProposalDiff: (proposal: AgentProposal) => void;
}> = ({ event, proposals, onInspectProposalDiff }) => {
  const [expanded, setExpanded] = useState(event.status === 'error');
  const matchingProposal = useMemo(
    () =>
      event.category === 'file'
        ? findProposalForFileRef(proposals, {
            proposalId: event.proposalId,
            path: event.path,
          })
        : undefined,
    [event.category, event.path, event.proposalId, proposals]
  );

  const hasExpandableDetails = Boolean(
    event.output || (event.diagnostics && event.diagnostics.length > 0)
  );

  return (
    <div className="px-2.5 py-1.5 space-y-1 text-[11px]">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-1.5 min-w-0 flex-1">
          <span className="mt-0.5">{renderEventStatusBadge(event.status)}</span>
          <span className="mt-0.5">{renderEventCategoryIcon(event.category)}</span>
          <div className="min-w-0 flex-1">
            <div className="font-mono-code text-[11px] break-all" style={{ color: 'var(--hce-text)' }}>
              {event.title}
            </div>
            {event.detail && (
              <div className="text-[10px] break-words" style={{ color: 'var(--hce-text-muted)' }}>
                {event.detail}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {(typeof event.additions === 'number' || typeof event.deletions === 'number') &&
            ((event.additions ?? 0) > 0 || (event.deletions ?? 0) > 0) && (
              <span className="font-mono-code text-[10px]">
                {(event.additions ?? 0) > 0 && (
                  <span style={{ color: 'var(--hce-success)' }}>+{event.additions}</span>
                )}{' '}
                {(event.deletions ?? 0) > 0 && (
                  <span style={{ color: 'var(--hce-danger)' }}>-{event.deletions}</span>
                )}
              </span>
            )}
          {typeof event.exitCode === 'number' && (
            <span
              className="font-mono-code text-[10px] px-1 py-0.5 rounded border"
              style={{
                borderColor: 'var(--hce-border)',
                color: event.exitCode === 0 ? 'var(--hce-success)' : 'var(--hce-danger)',
              }}
            >
              exit {event.exitCode}
            </span>
          )}
          {matchingProposal && (
            <button
              type="button"
              onClick={() => onInspectProposalDiff(matchingProposal)}
              className="px-1.5 py-0.5 rounded border text-[10px] inline-flex items-center gap-1 hover:bg-[var(--hce-surface-hover)]"
              style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
            >
              <Eye className="w-3 h-3" />
              <span>Diff</span>
            </button>
          )}
          {hasExpandableDetails && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="px-1.5 py-0.5 rounded border text-[10px] hover:bg-[var(--hce-surface-hover)]"
              style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
            >
              {expanded ? 'Hide Log' : 'Output'}
            </button>
          )}
        </div>
      </div>

      {expanded && hasExpandableDetails && (
        <div className="pl-5 space-y-1">
          {event.diagnostics && event.diagnostics.length > 0 && (
            <ul
              className="space-y-0.5 font-mono-code text-[10px]"
              style={{ color: 'var(--hce-danger)' }}
            >
              {event.diagnostics.slice(0, 12).map((diag, idx) => (
                <li key={idx} className="break-words">
                  {diag.path ? `${diag.path}${diag.line ? `:${diag.line}` : ''}: ` : ''}
                  {diag.message}
                </li>
              ))}
            </ul>
          )}
          {event.output && (
            <pre
              className="p-2 rounded border font-mono-code text-[10px] overflow-x-auto max-h-40 whitespace-pre-wrap break-words"
              style={{
                backgroundColor: 'var(--hce-surface)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text-muted)',
              }}
            >
              {event.output}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};

export const ExecutionDetailsPanel: React.FC<{
  events: AgentExecutionEvent[];
  proposals?: AgentProposal[];
  screenshots?: AgentScreenshotArtifact[];
  executionReport?: AgentExecutionReport | null;
  onInspectProposalDiff: (proposal: AgentProposal) => void;
  onSelectScreenshot?: (shot: AgentScreenshotArtifact) => void;
  defaultOpen?: boolean;
}> = ({
  events,
  proposals,
  screenshots,
  executionReport,
  onInspectProposalDiff,
  onSelectScreenshot,
  defaultOpen = false,
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [viewMode, setViewMode] = useState<'grouped' | 'chronological'>('grouped');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({
    planning_inspection: true,
  });

  const groups = useMemo(() => groupExecutionEvents(events), [events]);

  const hasContent =
    events.length > 0 ||
    (screenshots && screenshots.length > 0) ||
    Boolean(executionReport);
  if (!hasContent) return null;

  const errorCount = events.filter((e) => e.status === 'error').length;
  const fileOpsCount = events.filter((e) => e.category === 'file').length;
  const commandOpsCount = events.filter(
    (e) => e.category === 'command' || e.category === 'test' || e.category === 'build'
  ).length;

  const summaryBits: string[] = [];
  if (fileOpsCount > 0) summaryBits.push(`${fileOpsCount} file op${fileOpsCount === 1 ? '' : 's'}`);
  if (commandOpsCount > 0) summaryBits.push(`${commandOpsCount} command/test${commandOpsCount === 1 ? '' : 's'}`);
  if (screenshots && screenshots.length > 0) {
    summaryBits.push(`${screenshots.length} screenshot${screenshots.length === 1 ? '' : 's'}`);
  }
  if (errorCount > 0) summaryBits.push(`${errorCount} error${errorCount === 1 ? '' : 's'}`);

  return (
    <div
      data-testid="execution-details-panel"
      className="rounded border overflow-hidden text-xs"
      style={{
        backgroundColor: 'var(--hce-bg)',
        borderColor: errorCount > 0 ? 'var(--hce-danger)' : 'var(--hce-border)',
      }}
    >
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
        data-testid="execution-details-toggle"
        className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--hce-surface-hover)] transition-colors"
        style={{ backgroundColor: 'var(--hce-chrome)' }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {isOpen ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
          )}
          <Activity className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
          <span className="font-semibold text-[11px] truncate">Execution Details</span>
        </div>
        <span
          className="text-[10px] font-mono-code truncate"
          style={{ color: errorCount > 0 ? 'var(--hce-danger)' : 'var(--hce-text-muted)' }}
        >
          {summaryBits.join(' · ') || `${events.length} activity event${events.length === 1 ? '' : 's'}`}
        </span>
      </button>

      {isOpen && (
        <div className="p-2.5 space-y-2.5 border-t" style={{ borderColor: 'var(--hce-border)' }}>
          {events.length > 0 && (
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span style={{ color: 'var(--hce-text-muted)' }}>
                {events.length} recorded execution step{events.length === 1 ? '' : 's'}
              </span>
              <div className="inline-flex rounded border overflow-hidden" style={{ borderColor: 'var(--hce-border)' }}>
                <button
                  type="button"
                  onClick={() => setViewMode('grouped')}
                  className="px-2 py-0.5 font-medium"
                  style={{
                    backgroundColor:
                      viewMode === 'grouped' ? 'var(--hce-accent-soft)' : 'var(--hce-surface)',
                    color: viewMode === 'grouped' ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                  }}
                >
                  Grouped
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('chronological')}
                  className="px-2 py-0.5 font-medium border-l"
                  style={{
                    borderColor: 'var(--hce-border)',
                    backgroundColor:
                      viewMode === 'chronological' ? 'var(--hce-accent-soft)' : 'var(--hce-surface)',
                    color:
                      viewMode === 'chronological' ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                  }}
                >
                  Timeline
                </button>
              </div>
            </div>
          )}

          {events.length > 0 && viewMode === 'grouped' && (
            <div className="space-y-1.5">
              {groups.map((grp) => {
                const isGroupCollapsed = Boolean(collapsedGroups[grp.id]);
                return (
                  <div
                    key={grp.id}
                    className="rounded border overflow-hidden"
                    style={{ borderColor: 'var(--hce-border)' }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedGroups((prev) => ({
                          ...prev,
                          [grp.id]: !isGroupCollapsed,
                        }))
                      }
                      className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--hce-surface-hover)]"
                      style={{ backgroundColor: 'var(--hce-surface)' }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        {isGroupCollapsed ? (
                          <ChevronRight className="w-3 h-3 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3 h-3 shrink-0" />
                        )}
                        <span className="font-semibold text-[11px] truncate">{grp.label}</span>
                      </div>
                      <span className="font-mono-code text-[10px] shrink-0" style={{ color: grp.errorCount > 0 ? 'var(--hce-danger)' : 'var(--hce-text-muted)' }}>
                        {grp.events.length}
                        {grp.errorCount > 0 ? ` (${grp.errorCount} failed)` : ''}
                      </span>
                    </button>

                    {!isGroupCollapsed && (
                      <div className="divide-y border-t" style={{ borderColor: 'var(--hce-border)' }}>
                        {grp.events.map((ev) => (
                          <ExecutionEventRow
                            key={ev.id}
                            event={ev}
                            proposals={proposals}
                            onInspectProposalDiff={onInspectProposalDiff}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {events.length > 0 && viewMode === 'chronological' && (
            <div
              className="rounded border divide-y"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              {events.map((ev) => (
                <ExecutionEventRow
                  key={ev.id}
                  event={ev}
                  proposals={proposals}
                  onInspectProposalDiff={onInspectProposalDiff}
                />
              ))}
            </div>
          )}

          {screenshots && screenshots.length > 0 && onSelectScreenshot && (
            <ScreenshotCaptureStrip
              screenshots={screenshots}
              onSelectShot={onSelectScreenshot}
            />
          )}

          {executionReport && <ExecutionReportDisclosure report={executionReport} />}
        </div>
      )}
    </div>
  );
};
