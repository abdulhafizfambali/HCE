import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  Bot,
  Check,
  CheckCheck,
  Circle,
  Clock,
  Copy,
  Download,
  Eye,
  FileAudio,
  FileCode2,
  FilePlus2,
  FileText,
  Flame,
  FolderPlus,
  Hammer,
  Image as ImageIcon,
  Loader2,
  Mic,
  Package,
  Paperclip,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  Upload,
  Video,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AgentAttachment,
  AgentChecklistItem,
  AgentExecutionEvent,
  AgentExecutionReport,
  AgentMessage,
  AgentProgressUpdate,
  AgentProposal,
  AgentScreenshotArtifact,
  AttachmentCategory,
  BuildDeliverable,
  QueuedAgentPrompt,
  WorkspaceFile,
} from '../types/ide';
import { hceFetch } from '../utils/apiClient';
import { computeLineDiff, getCompactDiffHunks } from '../utils/diffEngine';
import { formatElapsedDuration, formatPromptQueueLabel } from '../utils/agentAndTerminalHelpers';
import {
  deriveChangedFilesSummary,
  getBuildModeActionableProposals,
} from '../utils/buildModePresentation';
import { RichMessageContent } from './RichMessageContent';
import {
  ExecutionReportDisclosure,
  ScreenshotCaptureStrip,
  ScreenshotLightboxModal,
} from './AgentVerificationViews';
import {
  BuildProgressTimeline,
  ChangedFilesSummaryCard,
  ExecutionDetailsPanel,
} from './BuildModeViews';
import {
  extractOfficeDocumentText,
  inferAttachmentDescriptor,
  MAX_ATTACHMENT_SIZE_BYTES,
} from '../utils/attachmentParser';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const CopySvgButton: React.FC<{
  text: string;
  label?: string;
  title?: string;
  ariaLabel?: string;
  testId?: string;
  disabled?: boolean;
}> = ({ text, label, title = 'Copy', ariaLabel = 'Copy to clipboard', testId, disabled = false }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (disabled || !text) return;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      disabled={disabled || !text}
      title={copied ? 'Copied!' : title}
      aria-label={copied ? 'Copied' : ariaLabel}
      data-testid={testId}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition-colors hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
      style={{
        borderColor: copied ? 'var(--hce-success)' : 'var(--hce-border)',
        color: copied ? 'var(--hce-success)' : 'var(--hce-text-muted)',
        backgroundColor: 'var(--hce-surface)',
      }}
    >
      {copied ? <Check className="w-3 h-3 shrink-0" /> : <Copy className="w-3 h-3 shrink-0" />}
      {label && <span>{copied ? 'Copied' : label}</span>}
    </button>
  );
};

interface AIAgentPanelProps {
  files: Record<string, WorkspaceFile>;
  activeFilePath: string | null;
  messages: AgentMessage[];
  isLoading: boolean;
  liveStatus?: string;
  liveSteps?: string[];
  liveChecklist?: AgentChecklistItem[];
  liveDeliverables?: BuildDeliverable[];
  liveScreenshots?: AgentScreenshotArtifact[];
  liveReport?: AgentExecutionReport | null;
  liveProgressUpdates?: AgentProgressUpdate[];
  liveExecutionEvents?: AgentExecutionEvent[];
  activeRequestStartedAt?: number | null;
  lastRunDurationMs?: number | null;
  promptQueue: QueuedAgentPrompt[];
  buildMode: boolean;
  onToggleBuildMode: () => void;
  hasLocalFolder?: boolean;
  canRevertMessageId?: (messageId: string) => boolean;
  onRevertBuildMessage?: (messageId: string) => void;
  onSendPrompt: (
    prompt: string,
    contextFiles: string[],
    attachments: AgentAttachment[]
  ) => void;
  onRemoveQueuedPrompt: (id: string) => void;
  onApproveProposal: (messageId: string, proposalId: string) => void;
  onRejectProposal: (messageId: string, proposalId: string) => void;
  onApproveAllInMessage: (messageId: string) => void;
  onRejectAllInMessage: (messageId: string) => void;
  onInspectProposalDiff: (proposal: AgentProposal) => void;
  onClearChat: () => void;
  isCancelling?: boolean;
  onCancelRun?: () => void;
}

const ExecutionChecklistCard: React.FC<{ items: AgentChecklistItem[]; title?: string }> = ({
  items,
  title = 'Execution Plan Checklist',
}) => {
  if (!items.length) return null;
  return (
    <div
      data-testid="agent-checklist-card"
      className="rounded border px-2.5 py-2 text-[11px] space-y-1.5"
      style={{
        backgroundColor: 'var(--hce-bg)',
        borderColor: 'var(--hce-border)',
      }}
    >
      <div className="font-semibold text-[10px] uppercase tracking-wider" style={{ color: 'var(--hce-text-muted)' }}>
        {title}
      </div>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.id} className="flex items-start gap-1.5">
            {item.status === 'completed' ? (
              <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--hce-success)' }} />
            ) : item.status === 'in_progress' ? (
              <Loader2 className="w-3.5 h-3.5 shrink-0 mt-0.5 animate-spin" style={{ color: 'var(--hce-accent)' }} />
            ) : item.status === 'failed' ? (
              <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--hce-danger)' }} />
            ) : (
              <Circle className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-50" style={{ color: 'var(--hce-text-muted)' }} />
            )}
            <span
              style={{
                color:
                  item.status === 'completed'
                    ? 'var(--hce-text)'
                    : item.status === 'in_progress'
                      ? 'var(--hce-accent)'
                      : item.status === 'failed'
                        ? 'var(--hce-danger)'
                        : 'var(--hce-text-muted)',
              }}
            >
              {item.label}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

const DeliverableCardsList: React.FC<{ items: BuildDeliverable[] }> = ({ items }) => {
  if (!items.length) return null;
  return (
    <div data-testid="agent-deliverables-list" className="space-y-2 pt-1">
      {items.map((item) => {
        const sizeLabel =
          item.sizeBytes >= 1024 * 1024
            ? `${(item.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(1, Math.ceil(item.sizeBytes / 1024))} KB`;
        return (
          <div
            key={item.id}
            data-testid="agent-deliverable-card"
            className="rounded-md border p-2.5 text-xs space-y-1.5"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-accent)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Package className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                <span className="font-semibold truncate">{item.filename}</span>
              </div>
              <span
                className="px-1.5 py-0.5 rounded border text-[10px] font-mono-code shrink-0"
                style={{
                  borderColor: 'var(--hce-border)',
                  backgroundColor: 'var(--hce-surface)',
                  color: 'var(--hce-text-muted)',
                }}
              >
                {item.platform} · {sizeLabel}
              </span>
            </div>
            <p className="text-[11px] leading-snug" style={{ color: 'var(--hce-text-muted)' }}>
              {item.summary}
            </p>
            {item.instructions && (
              <p className="text-[11px] font-mono-code leading-snug break-words" style={{ color: 'var(--hce-text)' }}>
                {item.instructions}
              </p>
            )}
            <div className="pt-1">
              <a
                href={item.url}
                download={item.filename}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium text-white hover:opacity-90"
                style={{ backgroundColor: 'var(--hce-accent)' }}
              >
                <Download className="w-3 h-3" />
                <span>Download {item.filename}</span>
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const ProposalDiffCard: React.FC<{
  proposal: AgentProposal;
  onApprove: () => void;
  onReject: () => void;
  onInspectDiff: () => void;
}> = ({ proposal, onApprove, onReject, onInspectDiff }) => {
  const [rulesAgreed, setRulesAgreed] = useState(
    Boolean(proposal.firebaseConfig?.rulesAgreedByUser)
  );
  const diff = useMemo(
    () => computeLineDiff(proposal.originalContent, proposal.proposedContent),
    [proposal.originalContent, proposal.proposedContent]
  );
  const hunks = useMemo(() => getCompactDiffHunks(diff, 2).slice(0, 24), [diff]);

  const isCommand = proposal.action === 'command';
  const isBulkDelete = proposal.action === 'delete_bulk';
  const isCreateFolder = proposal.action === 'create_folder';
  const isRename = proposal.action === 'rename';
  const isFirebaseSetup = proposal.action === 'firebase_setup' && Boolean(proposal.firebaseConfig);
  const fb = proposal.firebaseConfig;

  const actionLabel = isFirebaseSetup
    ? 'Firebase Project & Rules Agreement'
    : isCommand
      ? 'Run Terminal Command'
      : isBulkDelete
        ? proposal.deleteScope === 'all'
          ? 'Delete All Workspace Files & Folders'
          : 'Delete Folder & Contents'
        : isCreateFolder
          ? proposal.isWorkspaceRoot
            ? 'Create Workspace Folder'
            : 'Create Folder'
          : isRename
            ? 'Rename File / Folder'
            : proposal.action === 'create'
              ? 'Create File'
              : proposal.action === 'delete'
                ? 'Delete File'
                : 'Modify File';

  return (
    <div
      data-testid={isFirebaseSetup ? 'firebase-rules-permission-card' : undefined}
      className="rounded-md border overflow-hidden text-xs"
      style={{
        backgroundColor: 'var(--hce-bg)',
        borderColor:
          proposal.status === 'pending'
            ? isBulkDelete
              ? 'var(--hce-danger)'
              : 'var(--hce-accent)'
            : proposal.status === 'approved'
              ? 'var(--hce-success)'
              : 'var(--hce-border)',
      }}
    >
      <div
        className="px-2.5 py-2 flex items-center justify-between gap-2 border-b"
        style={{
          backgroundColor: 'var(--hce-surface)',
          borderColor: 'var(--hce-border)',
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[11px]">
            {isFirebaseSetup ? (
              <Flame
                className="w-3.5 h-3.5 shrink-0"
                style={{
                  color:
                    proposal.status === 'approved'
                      ? 'var(--hce-success)'
                      : proposal.status === 'rejected'
                        ? 'var(--hce-text-muted)'
                        : '#f59e0b',
                }}
              />
            ) : isCommand ? (
              <Terminal
                className="w-3.5 h-3.5 shrink-0"
                style={{
                  color:
                    proposal.status === 'approved'
                      ? 'var(--hce-success)'
                      : proposal.status === 'rejected'
                        ? 'var(--hce-text-muted)'
                        : 'var(--hce-accent)',
                }}
              />
            ) : isBulkDelete ? (
              <Trash2
                className="w-3.5 h-3.5 shrink-0"
                style={{
                  color:
                    proposal.status === 'approved'
                      ? 'var(--hce-success)'
                      : proposal.status === 'rejected'
                        ? 'var(--hce-text-muted)'
                        : 'var(--hce-danger)',
                }}
              />
            ) : isCreateFolder ? (
              <FolderPlus
                className="w-3.5 h-3.5 shrink-0"
                style={{
                  color:
                    proposal.status === 'approved'
                      ? 'var(--hce-success)'
                      : proposal.status === 'rejected'
                        ? 'var(--hce-text-muted)'
                        : 'var(--hce-accent)',
                }}
              />
            ) : (
              <ShieldCheck
                className="w-3.5 h-3.5 shrink-0"
                style={{
                  color:
                    proposal.status === 'approved'
                      ? 'var(--hce-success)'
                      : proposal.status === 'rejected'
                        ? 'var(--hce-text-muted)'
                        : 'var(--hce-accent)',
                }}
              />
            )}
            <span className="font-semibold">{actionLabel}</span>
            {isBulkDelete ? (
              <>
                <span style={{ color: 'var(--hce-text-muted)' }}>·</span>
                <span className="font-mono-code text-[11px]" style={{ color: 'var(--hce-danger)' }}>
                  {proposal.affectedCount ?? 0} files
                </span>
              </>
            ) : (
              !isCommand &&
              !isCreateFolder &&
              !isRename &&
              !isFirebaseSetup && (
                <>
                  <span style={{ color: 'var(--hce-text-muted)' }}>·</span>
                  <span className="font-mono-code text-[11px]" style={{ color: 'var(--hce-success)' }}>
                    +{diff.additions}
                  </span>
                  <span className="font-mono-code text-[11px]" style={{ color: 'var(--hce-danger)' }}>
                    -{diff.deletions}
                  </span>
                </>
              )
            )}
          </div>
          <div className="mt-0.5 font-mono-code text-[11px] truncate" title={proposal.path}>
            {isFirebaseSetup && fb
              ? `${fb.projectName} (${fb.projectId}) · ${fb.platform} · db: ${fb.databaseId || '(default)'}`
              : isCommand
                ? `cwd: /${proposal.cwd || 'project-root'}`
                : isCreateFolder
                  ? `${proposal.path}/`
                  : isRename
                    ? `${proposal.path} → ${proposal.newPath || proposal.proposedContent}`
                    : proposal.path}
          </div>
          {(isCreateFolder || isRename || isFirebaseSetup || isCommand) && proposal.rationale && (
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
              {proposal.rationale}
            </div>
          )}
        </div>

        {!isCommand && !isBulkDelete && !isCreateFolder && !isRename && !isFirebaseSetup && (
          <button
            type="button"
            onClick={onInspectDiff}
            title="Open in Full Diff Editor"
            aria-label={`Review full diff for ${proposal.path}`}
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)] shrink-0"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {isFirebaseSetup && fb ? (
        <div className="px-2.5 py-2 space-y-2 text-[11px]">
          <div className="space-y-1">
            <div className="font-semibold text-[10px] uppercase tracking-wider" style={{ color: 'var(--hce-text-muted)' }}>
              Proposed Firestore Security Rules (firestore.rules)
            </div>
            <pre
              className="max-h-44 overflow-auto p-2 rounded border font-mono-code text-[10px] whitespace-pre-wrap break-words"
              style={{
                backgroundColor: 'var(--hce-chrome)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            >
              {fb.firestoreRules}
            </pre>
          </div>
          {fb.cliCommands && fb.cliCommands.length > 0 && (
            <div className="text-[10px] font-mono-code space-y-0.5" style={{ color: 'var(--hce-text-muted)' }}>
              <div className="font-sans font-semibold uppercase tracking-wider">Firebase CLI Setup Steps:</div>
              {fb.cliCommands.map((cmd, idx) => (
                <div key={idx} className="truncate">
                  $ {cmd}
                </div>
              ))}
            </div>
          )}
          {proposal.status === 'pending' && (
            <label
              className="flex items-start gap-2 p-2 rounded border cursor-pointer select-none"
              style={{
                backgroundColor: 'var(--hce-surface)',
                borderColor: rulesAgreed ? 'var(--hce-success)' : 'var(--hce-border)',
              }}
            >
              <input
                type="checkbox"
                checked={rulesAgreed}
                onChange={(e) => setRulesAgreed(e.target.checked)}
                data-testid="firebase-rules-agree-checkbox"
                className="mt-0.5 shrink-0"
              />
              <span style={{ color: 'var(--hce-text)' }}>
                I review and agree to these Firestore Security Rules and authorize creating &amp; connecting Firebase files in this workspace.
              </span>
            </label>
          )}
        </div>
      ) : isRename ? (
        <div
          className="px-2.5 py-2 font-mono-code text-[11px] flex items-center gap-2"
          style={{ backgroundColor: 'var(--hce-chrome)' }}
        >
          <span className="truncate opacity-80">{proposal.path}</span>
          <ArrowRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
          <span className="truncate font-semibold" style={{ color: 'var(--hce-accent)' }}>
            {proposal.newPath || proposal.proposedContent}
          </span>
        </div>
      ) : isBulkDelete ? (
        proposal.originalContent && (
          <pre
            className="max-h-32 overflow-auto px-2.5 py-2 font-mono-code text-[10px] whitespace-pre-wrap break-all"
            style={{
              backgroundColor: 'var(--hce-diff-del-bg)',
              color: 'var(--hce-text)',
            }}
          >
            {proposal.originalContent}
          </pre>
        )
      ) : isCommand ? (
        <div className="px-2.5 py-2 font-mono-code text-[11px] space-y-2">
          <div
            className="px-2 py-1.5 rounded border whitespace-pre-wrap break-all"
            style={{
              backgroundColor: 'var(--hce-chrome)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text)',
            }}
          >
            $ {proposal.command || proposal.proposedContent}
          </div>
          {proposal.commandOutput !== undefined && (
            <pre
              className="max-h-36 overflow-auto px-2 py-1.5 rounded border text-[10px] whitespace-pre-wrap break-all"
              style={{
                backgroundColor: 'var(--hce-surface)',
                borderColor: 'var(--hce-border)',
                color:
                  proposal.commandExitCode && proposal.commandExitCode !== 0
                    ? 'var(--hce-danger)'
                    : 'var(--hce-text-muted)',
              }}
            >
              {proposal.commandOutput || '(no output)'}
            </pre>
          )}
        </div>
      ) : isCreateFolder ? null : (
        hunks.length > 0 && (
          <div className="max-h-36 overflow-auto font-mono-code text-[11px] leading-5">
            {hunks.map((line, i) => (
              <div
                key={i}
                className="px-2 whitespace-pre"
                style={{
                  backgroundColor:
                    line.type === 'add'
                      ? 'var(--hce-diff-add-bg)'
                      : line.type === 'remove'
                        ? 'var(--hce-diff-del-bg)'
                        : 'transparent',
                }}
              >
                <span
                  className="inline-block w-4 select-none"
                  style={{
                    color:
                      line.type === 'add'
                        ? 'var(--hce-success)'
                        : line.type === 'remove'
                          ? 'var(--hce-danger)'
                          : 'var(--hce-text-muted)',
                  }}
                >
                  {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                </span>
                {line.text}
              </div>
            ))}
          </div>
        )
      )}

      <div
        className="px-2.5 py-1.5 border-t flex items-center justify-between gap-2"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        {proposal.status === 'pending' ? (
          <>
            <span className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
              {isFirebaseSetup ? 'Rules agreement required' : 'Permission required'}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onReject}
                className="px-2.5 py-1 rounded border text-[11px] font-medium hover:bg-[var(--hce-surface-hover)] flex items-center gap-1"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
              >
                <X className="w-3 h-3" />
                <span>Reject</span>
              </button>
              <button
                type="button"
                onClick={onApprove}
                disabled={isFirebaseSetup && !rulesAgreed}
                className="px-2.5 py-1 rounded text-[11px] font-medium text-white flex items-center gap-1 disabled:opacity-40"
                style={{
                  backgroundColor: isBulkDelete ? 'var(--hce-danger)' : 'var(--hce-accent)',
                }}
              >
                {isCommand ? (
                  <Play className="w-3 h-3" />
                ) : isBulkDelete ? (
                  <Trash2 className="w-3 h-3" />
                ) : (
                  <Check className="w-3 h-3" />
                )}
                <span>
                  {isFirebaseSetup
                    ? 'Agree to Rules & Connect'
                    : isCommand
                      ? 'Approve & Run'
                      : isBulkDelete
                        ? 'Approve & Delete'
                        : 'Approve & Apply'}
                </span>
              </button>
            </div>
          </>
        ) : (
          <span
            className="text-[11px] font-medium"
            style={{
              color: proposal.status === 'approved' ? 'var(--hce-success)' : 'var(--hce-text-muted)',
            }}
          >
            {proposal.status === 'approved'
              ? isFirebaseSetup
                ? 'Rules agreed & Firebase files written'
                : isCommand
                  ? `Executed (exit ${proposal.commandExitCode ?? 0})`
                  : isBulkDelete
                    ? 'Deleted from workspace'
                    : 'Applied'
              : 'Rejected'}
          </span>
        )}
      </div>
    </div>
  );
};

function renderAttachmentIcon(category?: AttachmentCategory) {
  switch (category) {
    case 'image':
      return <ImageIcon className="w-2.5 h-2.5 shrink-0" />;
    case 'video':
      return <Video className="w-2.5 h-2.5 shrink-0" />;
    case 'audio':
      return <FileAudio className="w-2.5 h-2.5 shrink-0" />;
    case 'code':
      return <FileCode2 className="w-2.5 h-2.5 shrink-0" />;
    default:
      return <FileText className="w-2.5 h-2.5 shrink-0" />;
  }
}

async function readLocalFilesAsAttachments(
  fileList: FileList | File[]
): Promise<{ loaded: AgentAttachment[]; errors: string[] }> {
  const loaded: AgentAttachment[] = [];
  const errors: string[] = [];
  const list = Array.from(fileList).slice(0, 16);

  for (const f of list) {
    if (f.size > MAX_ATTACHMENT_SIZE_BYTES) {
      errors.push(`${f.name} exceeds 20 MB limit.`);
      continue;
    }

    const desc = inferAttachmentDescriptor(f.name, f.type);

    if (desc.mode === 'binary') {
      const base64Data = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => {
          const res = typeof reader.result === 'string' ? reader.result : '';
          const comma = res.indexOf(',');
          resolve(comma !== -1 ? res.slice(comma + 1) : res);
        };
        reader.onerror = () => resolve('');
        reader.readAsDataURL(f);
      });
      if (base64Data) {
        loaded.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: f.name,
          mimeType: desc.mimeType,
          size: f.size,
          kind: 'binary',
          category: desc.category,
          base64Data,
        });
      } else {
        errors.push(`Could not read binary file ${f.name}.`);
      }
    } else if (desc.mode === 'office') {
      try {
        const buffer = await f.arrayBuffer();
        const extracted = await extractOfficeDocumentText(f.name, buffer);
        loaded.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: f.name,
          mimeType: desc.mimeType,
          size: f.size,
          kind: 'text',
          category: 'document',
          textContent: extracted,
        });
      } catch (err) {
        errors.push(
          `Could not parse ${f.name}: ${err instanceof Error ? err.message : 'invalid archive'}`
        );
      }
    } else {
      try {
        const textContent = await f.text();
        loaded.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          name: f.name,
          mimeType: desc.mimeType,
          size: f.size,
          kind: 'text',
          category: desc.category,
          textContent,
        });
      } catch {
        errors.push(`Could not read text file ${f.name}.`);
      }
    }
  }
  return { loaded, errors };
}

export const AIAgentPanel: React.FC<AIAgentPanelProps> = ({
  files,
  activeFilePath,
  messages,
  isLoading,
  liveStatus,
  liveSteps = [],
  liveChecklist = [],
  liveDeliverables = [],
  liveScreenshots = [],
  liveReport = null,
  liveProgressUpdates = [],
  liveExecutionEvents = [],
  activeRequestStartedAt,
  lastRunDurationMs,
  promptQueue,
  buildMode,
  onToggleBuildMode,
  hasLocalFolder = false,
  canRevertMessageId,
  onRevertBuildMessage,
  onSendPrompt,
  onRemoveQueuedPrompt,
  onApproveProposal,
  onRejectProposal,
  onApproveAllInMessage,
  onRejectAllInMessage,
  onInspectProposalDiff,
  onClearChat,
  isCancelling = false,
  onCancelRun,
}) => {
  const [input, setInput] = useState('');
  const [includeActive, setIncludeActive] = useState(true);
  const [attachedWorkspaceFiles, setAttachedWorkspaceFiles] = useState<string[]>([]);
  const [uploadedAttachments, setUploadedAttachments] = useState<AgentAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [speechError, setSpeechError] = useState<string | null>(null);
  const [previewShotState, setPreviewShotState] = useState<{
    shot: AgentScreenshotArtifact;
    list: AgentScreenshotArtifact[];
  } | null>(null);
  const SINGLE_LINE_HEIGHT = 22;
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [manualComposerHeight, setManualComposerHeight] = useState<number | null>(null);
  const [autoComposerHeight, setAutoComposerHeight] = useState(SINGLE_LINE_HEIGHT);

  const panelRef = useRef<HTMLElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const filePickerRef = useRef<HTMLDivElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);

  const effectiveComposerHeight =
    manualComposerHeight !== null ? manualComposerHeight : input ? autoComposerHeight : SINGLE_LINE_HEIGHT;

  useLayoutEffect(() => {
    if (manualComposerHeight !== null) return;
    const el = textareaRef.current;
    if (!el) return;
    if (!input) {
      setAutoComposerHeight(SINGLE_LINE_HEIGHT);
      return;
    }
    el.style.height = `${SINGLE_LINE_HEIGHT}px`;
    const maxAuto = Math.max(
      140,
      Math.floor((panelRef.current?.clientHeight ?? window.innerHeight) * 0.45)
    );
    const measured = Math.min(maxAuto, Math.max(SINGLE_LINE_HEIGHT, el.scrollHeight));
    setAutoComposerHeight(measured);
  }, [input, manualComposerHeight]);

  useEffect(() => {
    if (!isLoading || !activeRequestStartedAt) {
      return;
    }
    setLiveElapsedMs(Math.max(0, Date.now() - activeRequestStartedAt));
    const timer = setInterval(() => {
      setLiveElapsedMs(Math.max(0, Date.now() - activeRequestStartedAt));
    }, 250);
    return () => clearInterval(timer);
  }, [isLoading, activeRequestStartedAt]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, isLoading, liveStatus]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (filePickerRef.current && !filePickerRef.current.contains(e.target as Node)) {
        setShowFilePicker(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, []);

  const effectiveContextFiles = useMemo(() => {
    const set = new Set(attachedWorkspaceFiles);
    if (includeActive && activeFilePath && files[activeFilePath]) {
      set.add(activeFilePath);
    }
    return Array.from(set);
  }, [attachedWorkspaceFiles, includeActive, activeFilePath, files]);

  const canSubmit = input.trim().length > 0 || uploadedAttachments.length > 0;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const text = input.trim() || `Analyze the ${uploadedAttachments.length} attached file(s).`;
    onSendPrompt(text, effectiveContextFiles, uploadedAttachments);
    setInput('');
    setManualComposerHeight(null);
    setAutoComposerHeight(SINGLE_LINE_HEIGHT);
    setUploadedAttachments([]);
    setShowFilePicker(false);
    setTimeout(() => listEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 50);
  };

  const appendLocalAttachments = async (filesToLoad: FileList | File[]) => {
    setAttachmentError(null);
    const { loaded, errors } = await readLocalFilesAsAttachments(filesToLoad);
    if (loaded.length > 0) {
      setUploadedAttachments((prev) => [...prev, ...loaded]);
    }
    if (errors.length > 0) {
      setAttachmentError(errors.join(' '));
    }
  };

  const handleLocalFilesChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    await appendLocalAttachments(fileList);
    e.target.value = '';
  };

  const startComposerResize = (startY: number, startHeight: number) => {
    const maxAllowed = Math.max(
      180,
      Math.floor((panelRef.current?.clientHeight ?? window.innerHeight) * 0.65)
    );
    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      setManualComposerHeight(
        Math.max(SINGLE_LINE_HEIGHT, Math.min(maxAllowed, startHeight + delta))
      );
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleSpeechToText = async () => {
    setSpeechError(null);
    if (isListening) {
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      setIsListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = navigator.language || 'en-US';
        const baseText = input.trim();

        rec.onresult = (event) => {
          let finalized = '';
          let interim = '';
          for (let i = 0; i < event.results.length; i++) {
            const seg = event.results[i];
            const transcript = seg[0]?.transcript ?? '';
            if (seg.isFinal) {
              finalized += transcript;
            } else {
              interim += transcript;
            }
          }
          const combined = `${baseText ? `${baseText} ` : ''}${finalized}${interim}`.trim();
          setInput(combined);
        };
        rec.onerror = (ev) => {
          setIsListening(false);
          if (ev.error && ev.error !== 'no-speech' && ev.error !== 'aborted') {
            setSpeechError(`Mic error: ${ev.error}`);
          }
        };
        rec.onend = () => {
          setIsListening(false);
        };
        recognitionRef.current = rec;
        rec.start();
        setIsListening(true);
        return;
      } catch {
        // fall through to MediaRecorder fallback
      }
    }

    // Fallback: record audio & transcribe via Gemini 3.5 Transcribe
    if (!navigator.mediaDevices?.getUserMedia) {
      setSpeechError('Microphone speech-to-text is not supported in this browser.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setIsListening(false);
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const base64 = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => {
            const s = typeof reader.result === 'string' ? reader.result : '';
            const idx = s.indexOf(',');
            resolve(idx !== -1 ? s.slice(idx + 1) : s);
          };
          reader.readAsDataURL(blob);
        });
        if (!base64) return;
        try {
          const res = await hceFetch('/api/agent/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioBase64: base64, mimeType: blob.type || 'audio/webm' }),
          });
          const data = (await res.json()) as { text?: string; error?: string };
          if (res.ok && data.text) {
            setInput((prev) => `${prev.trim() ? `${prev.trim()} ` : ''}${data.text!.trim()}`);
          } else if (data.error) {
            setSpeechError(data.error);
          }
        } catch {
          setSpeechError('Failed to transcribe speech.');
        }
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsListening(true);
    } catch {
      setSpeechError('Microphone permission denied.');
      setIsListening(false);
    }
  };

  const allPaths = useMemo(() => Object.keys(files).sort(), [files]);

  const quickPrompts = useMemo(() => {
    if (allPaths.length === 0) {
      return [
        'Scaffold a clean TypeScript + Node.js starter project with unit tests and verify it works.',
        'Create a Python service script with an HTTP health check and README.',
        'Explain what languages, shortcuts, and workflows Hafiz Code Editor supports.',
      ];
    }
    if (files['src/utils/math.ts'] && files['crates/parser/src/lib.rs']) {
      return [
        'Inspect src/utils/math.ts, fix the FIXME validation check, and propose an edit.',
        'Explain how crates/parser/src/lib.rs tokenizes source input.',
        'Review the whole project structure and create a clean CONTRIBUTING.md file.',
      ];
    }
    return [
      'Summarize the files and architecture in this workspace.',
      'Find any TODO or FIXME comments and potential issues across the project.',
      'Create a clean README.md documenting this workspace.',
    ];
  }, [allPaths.length, files]);

  const queueBannerLabel = formatPromptQueueLabel(promptQueue.length);

  return (
    <aside
      ref={panelRef}
      aria-label="HCE AI Coding Agent"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setIsDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setIsDragOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          void appendLocalAttachments(e.dataTransfer.files);
        }
      }}
      className="h-full flex flex-col border-l select-none relative"
      style={{
        backgroundColor: 'var(--hce-surface)',
        borderColor: isDragOver ? 'var(--hce-accent)' : 'var(--hce-border)',
        color: 'var(--hce-text)',
      }}
    >
      {/* Hidden multi-file attachment picker (documents, .docx, .pptx, .xlsx, PDF, photos, videos, audio, HTML/CSS/code) */}
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        accept=".docx,.pptx,.xlsx,.odt,.odp,.ods,.pdf,.txt,.md,.csv,.tsv,.rtf,.html,.htm,.css,.scss,.sass,.less,.js,.jsx,.ts,.tsx,.py,.json,.xml,.svg,.yaml,.yml,.sql,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.mp4,.webm,.mov,.avi,.mkv,.m4v,.mp3,.wav,.ogg,.m4a,.aac,.flac,image/*,video/*,audio/*,application/pdf,text/*"
        className="hidden"
        aria-label="Attach multiple files from computer"
        onChange={handleLocalFilesChosen}
      />

      {/* Top Header */}
      <div
        className="h-9 px-3 flex items-center justify-between border-b shrink-0"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Bot className="w-4 h-4 shrink-0" style={{ color: 'var(--hce-accent)' }} />
          <span className="text-[11px] font-semibold tracking-wider uppercase truncate">
            HCE Agent
          </span>
          {(isLoading || typeof lastRunDurationMs === 'number') && (
            <span
              data-testid="agent-header-timer"
              title={isLoading ? 'Agent active working timer' : 'Duration of last completed agent run'}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono-code text-[10px] shrink-0"
              style={{
                backgroundColor: isLoading ? 'var(--hce-accent-soft)' : 'var(--hce-bg)',
                borderColor: isLoading ? 'var(--hce-accent)' : 'var(--hce-border)',
                color: isLoading ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
              }}
            >
              <Clock className={`w-2.5 h-2.5 ${isLoading ? 'animate-pulse' : ''}`} />
              <span>
                {formatElapsedDuration(isLoading ? liveElapsedMs : lastRunDurationMs ?? 0)}
              </span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClearChat}
            aria-label="New AI Chat Session"
            title="New Chat"
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4 select-text">
        {messages.length === 0 ? (
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <div className="text-xs font-semibold">Autonomous Workspace AI Coding Agent</div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
                {buildMode
                  ? `Build Mode is active: the agent inspects your project (${allPaths.length} files), creates folders/files, and runs build & test commands autonomously in a live sandbox before saving. Created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University.`
                  : `Review Mode is active: the agent inspects your project (${allPaths.length} files), builds multi-file solutions from a single prompt, and stages edits/commands for your approval. Created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University.`}
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium" style={{ color: 'var(--hce-text-muted)' }}>
                Try a prompt
              </div>
              {quickPrompts.map((qp) => (
                <button
                  key={qp}
                  type="button"
                  onClick={() => onSendPrompt(qp, effectiveContextFiles, uploadedAttachments)}
                  className="w-full p-2.5 rounded border text-left text-xs leading-snug hover:bg-[var(--hce-surface-hover)] transition-colors"
                  style={{
                    backgroundColor: 'var(--hce-bg)',
                    borderColor: 'var(--hce-border)',
                  }}
                >
                  {qp}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => {
            const isBuildRun = Boolean(msg.buildMode);
            const renderedProposals = isBuildRun
              ? getBuildModeActionableProposals(msg.proposals, Boolean(hasLocalFolder))
              : msg.proposals ?? [];
            const pendingCount = renderedProposals.filter(
              (p) => p.status === 'pending' && p.action !== 'firebase_setup'
            ).length;
            const changedSummary = isBuildRun ? deriveChangedFilesSummary(msg) : [];
            const executionEvents = msg.executionEvents ?? [];

            return (
              <div key={msg.id} className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  <span
                    className="font-semibold flex items-center gap-1.5 min-w-0 truncate"
                    style={{ color: msg.role === 'user' ? 'var(--hce-text)' : 'var(--hce-accent)' }}
                  >
                    <span>{msg.role === 'user' ? 'You' : msg.role === 'error' ? 'Agent Error' : 'HCE Agent'}</span>
                    {msg.role === 'assistant' && msg.modelUsed && (
                      <span className="font-normal text-[10px] truncate" style={{ color: 'var(--hce-text-muted)' }}>
                        · {msg.modelUsed}
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    {typeof msg.durationMs === 'number' && msg.role !== 'user' && (
                      <span
                        data-testid="agent-message-duration"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono-code text-[10px]"
                        style={{
                          backgroundColor: 'var(--hce-bg)',
                          borderColor: 'var(--hce-border)',
                          color: 'var(--hce-text-muted)',
                        }}
                      >
                        <Clock className="w-2.5 h-2.5" />
                        <span>Worked {formatElapsedDuration(msg.durationMs)}</span>
                      </span>
                    )}
                    <span className="font-mono-code text-[10px]">
                      {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {msg.role === 'assistant' && isBuildRun && canRevertMessageId?.(msg.id) && onRevertBuildMessage && (
                      <button
                        type="button"
                        onClick={() => onRevertBuildMessage(msg.id)}
                        data-testid={`revert-build-${msg.id}`}
                        title="Revert workspace changes applied during this Build Mode run"
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium hover:bg-[var(--hce-surface-hover)]"
                        style={{
                          borderColor: 'var(--hce-border)',
                          color: 'var(--hce-text-muted)',
                          backgroundColor: 'var(--hce-surface)',
                        }}
                      >
                        <RotateCcw className="w-2.5 h-2.5 shrink-0" />
                        <span>Revert Build</span>
                      </button>
                    )}
                    {msg.role === 'assistant' && msg.content.trim().length > 0 && (
                      <CopySvgButton
                        text={msg.content}
                        title="Copy response"
                        ariaLabel="Copy agent response"
                        testId="copy-assistant-message"
                      />
                    )}
                  </div>
                </div>

                {!isBuildRun && msg.traces && msg.traces.length > 0 && (
                  <details
                    className="rounded border px-2.5 py-1.5 text-[11px]"
                    style={{
                      backgroundColor: 'var(--hce-bg)',
                      borderColor: 'var(--hce-border)',
                      color: 'var(--hce-text-muted)',
                    }}
                  >
                    <summary className="cursor-pointer font-medium select-none">
                      Workspace & verification steps ({msg.traces.length})
                    </summary>
                    <ul className="mt-1.5 space-y-1 font-mono-code text-[10px]">
                      {msg.traces.map((tr) => (
                        <li key={tr.id} className="truncate">
                          {tr.tool} · {tr.summary}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}

                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {msg.attachments.map((att) => (
                      <span
                        key={att.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono-code"
                        style={{
                          backgroundColor: 'var(--hce-bg)',
                          borderColor: 'var(--hce-border)',
                          color: 'var(--hce-text-muted)',
                        }}
                      >
                        {renderAttachmentIcon(att.category)}
                        <span className="truncate max-w-[140px]">{att.name}</span>
                      </span>
                    ))}
                  </div>
                )}

                {isBuildRun && msg.progressUpdates && msg.progressUpdates.length > 0 && (
                  <BuildProgressTimeline updates={msg.progressUpdates} />
                )}

                <div
                  dir="auto"
                  className="text-xs leading-relaxed break-words rounded-md p-2.5 border space-y-2.5"
                  style={{
                    backgroundColor:
                      msg.role === 'user'
                        ? 'var(--hce-accent-soft)'
                        : msg.role === 'error'
                          ? 'var(--hce-diff-del-bg)'
                          : 'var(--hce-bg)',
                    borderColor:
                      msg.role === 'error' ? 'var(--hce-danger)' : 'var(--hce-border)',
                    color: msg.role === 'error' ? 'var(--hce-danger)' : 'var(--hce-text)',
                  }}
                >
                  {msg.role !== 'error' ? (
                    <RichMessageContent content={msg.content} CopyButton={CopySvgButton} />
                  ) : (
                    <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                  )}
                </div>

                {msg.checklist && msg.checklist.length > 0 && (
                  <ExecutionChecklistCard items={msg.checklist} />
                )}

                {isBuildRun && changedSummary.length > 0 && (
                  <ChangedFilesSummaryCard
                    items={changedSummary}
                    proposals={msg.proposals}
                    onInspectProposalDiff={onInspectProposalDiff}
                  />
                )}

                {!isBuildRun && msg.screenshots && msg.screenshots.length > 0 && (
                  <ScreenshotCaptureStrip
                    screenshots={msg.screenshots}
                    onSelectShot={(shot) =>
                      setPreviewShotState({ shot, list: msg.screenshots ?? [shot] })
                    }
                  />
                )}

                {!isBuildRun && msg.executionReport && (
                  <ExecutionReportDisclosure report={msg.executionReport} />
                )}

                {msg.deliverables && msg.deliverables.length > 0 && (
                  <DeliverableCardsList items={msg.deliverables} />
                )}

                {isBuildRun &&
                  (executionEvents.length > 0 ||
                    (msg.screenshots && msg.screenshots.length > 0) ||
                    Boolean(msg.executionReport)) && (
                    <ExecutionDetailsPanel
                      events={executionEvents}
                      proposals={msg.proposals}
                      screenshots={msg.screenshots}
                      executionReport={msg.executionReport}
                      onInspectProposalDiff={onInspectProposalDiff}
                      onSelectScreenshot={(shot) =>
                        setPreviewShotState({ shot, list: msg.screenshots ?? [shot] })
                      }
                    />
                  )}

                {renderedProposals.length > 0 && (
                  <div className="space-y-2 pt-1">
                    {(pendingCount > 1 || (isBuildRun && hasLocalFolder && pendingCount > 0)) && (
                      <div
                        className="flex items-center justify-between px-2.5 py-1.5 rounded border text-[11px]"
                        style={{
                          backgroundColor: 'var(--hce-bg)',
                          borderColor: 'var(--hce-border)',
                        }}
                      >
                        <span>
                          {isBuildRun && hasLocalFolder
                            ? `${pendingCount} built file${pendingCount === 1 ? '' : 's'} ready in memory — save to local folder?`
                            : `${pendingCount} pending file permissions`}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onRejectAllInMessage(msg.id)}
                            className="px-2 py-0.5 rounded border hover:bg-[var(--hce-surface-hover)]"
                            style={{ borderColor: 'var(--hce-border)' }}
                          >
                            {isBuildRun && hasLocalFolder ? 'Discard' : 'Reject All'}
                          </button>
                          <button
                            type="button"
                            onClick={() => onApproveAllInMessage(msg.id)}
                            className="px-2 py-0.5 rounded text-white flex items-center gap-1"
                            style={{ backgroundColor: 'var(--hce-accent)' }}
                          >
                            <CheckCheck className="w-3 h-3" />
                            <span>{isBuildRun && hasLocalFolder ? 'Save All to Folder' : 'Approve All'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {renderedProposals.map((prop) => (
                      <ProposalDiffCard
                        key={prop.id}
                        proposal={prop}
                        onApprove={() => onApproveProposal(msg.id, prop.id)}
                        onReject={() => onRejectProposal(msg.id, prop.id)}
                        onInspectDiff={() => onInspectProposalDiff(prop)}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}

        {isLoading && (
          <div
            data-testid="agent-working-banner"
            className="p-3 rounded border text-xs space-y-2"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-accent)',
              color: 'var(--hce-text-muted)',
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FilePlus2 className="w-3.5 h-3.5 animate-pulse shrink-0" style={{ color: 'var(--hce-accent)' }} />
                <span className="font-medium truncate" style={{ color: 'var(--hce-text)' }}>
                  {liveStatus || 'Understanding request & planning workspace...'}
                </span>
              </div>
              <span
                data-testid="agent-live-timer"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border font-mono-code text-[10px] shrink-0"
                style={{
                  backgroundColor: 'var(--hce-accent-soft)',
                  borderColor: 'var(--hce-accent)',
                  color: 'var(--hce-accent)',
                }}
              >
                <Clock className="w-2.5 h-2.5 animate-pulse" />
                <span>{formatElapsedDuration(liveElapsedMs)}</span>
              </span>
            </div>

            {buildMode && liveProgressUpdates.length > 0 && (
              <BuildProgressTimeline updates={liveProgressUpdates} title="Live Progress" />
            )}

            {liveChecklist.length > 0 && (
              <ExecutionChecklistCard items={liveChecklist} title="Live Progress Checklist" />
            )}

            {!buildMode && liveScreenshots.length > 0 && (
              <ScreenshotCaptureStrip
                screenshots={liveScreenshots}
                onSelectShot={(shot) =>
                  setPreviewShotState({ shot, list: liveScreenshots })
                }
              />
            )}

            {!buildMode && liveReport && <ExecutionReportDisclosure report={liveReport} />}

            {liveDeliverables.length > 0 && (
              <DeliverableCardsList items={liveDeliverables} />
            )}

            {buildMode ? (
              (liveExecutionEvents.length > 0 ||
                liveScreenshots.length > 0 ||
                Boolean(liveReport)) && (
                <ExecutionDetailsPanel
                  events={liveExecutionEvents}
                  screenshots={liveScreenshots}
                  executionReport={liveReport}
                  onInspectProposalDiff={onInspectProposalDiff}
                  onSelectScreenshot={(shot) =>
                    setPreviewShotState({ shot, list: liveScreenshots })
                  }
                />
              )
            ) : (
              liveSteps.length > 1 && (
                <ul className="space-y-0.5 pl-5 border-l text-[11px]" style={{ borderColor: 'var(--hce-border)' }}>
                  {liveSteps.slice(-4, -1).map((stepText, idx) => (
                    <li key={`${idx}-${stepText}`} className="truncate opacity-80">
                      {stepText}
                    </li>
                  ))}
                </ul>
              )
            )}
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Adjustable Horizontal Divider between Chat Content & Prompt Box */}
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="horizontal"
        aria-label="Resize prompt input box"
        aria-valuemin={SINGLE_LINE_HEIGHT}
        aria-valuemax={380}
        aria-valuenow={effectiveComposerHeight}
        data-testid="agent-composer-resize-handle"
        onMouseDown={(e) => {
          e.preventDefault();
          startComposerResize(e.clientY, effectiveComposerHeight);
        }}
        onDoubleClick={() => setManualComposerHeight(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            setManualComposerHeight(Math.min(380, effectiveComposerHeight + 16));
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            const next = effectiveComposerHeight - 16;
            if (next <= SINGLE_LINE_HEIGHT) {
              setManualComposerHeight(null);
            } else {
              setManualComposerHeight(next);
            }
          }
        }}
        title="Drag up or down to adjust prompt box height (double-click to reset to auto 1-line expand)"
        className="group h-2 border-t flex items-center justify-center cursor-row-resize shrink-0 hover:bg-[var(--hce-accent-soft)] transition-colors"
        style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-chrome)' }}
      >
        <span
          className="w-8 h-0.5 rounded-full opacity-50 group-hover:opacity-100 transition-opacity"
          style={{ backgroundColor: 'var(--hce-text-muted)' }}
        />
      </div>

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-full min-w-0 px-2.5 pb-2.5 pt-1.5 space-y-2 shrink-0"
        style={{ backgroundColor: 'var(--hce-chrome)' }}
      >
        {/* Prompt Queue Status */}
        {promptQueue.length > 0 && (
          <div
            className="rounded border px-2.5 py-1.5 text-[11px] space-y-1"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-accent)',
            }}
          >
            <div className="flex items-center justify-between font-medium" style={{ color: 'var(--hce-accent)' }}>
              <span>{queueBannerLabel}</span>
            </div>
            <div className="space-y-1 max-h-20 overflow-y-auto">
              {promptQueue.map((qItem, idx) => (
                <div
                  key={qItem.id}
                  className="flex items-center justify-between gap-2 text-[11px]"
                  style={{ color: 'var(--hce-text-muted)' }}
                >
                  <span className="truncate">
                    {idx + 1}. {qItem.prompt}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveQueuedPrompt(qItem.id)}
                    aria-label="Remove queued prompt"
                    className="p-0.5 rounded hover:bg-[var(--hce-surface)] shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Context & Multi-File Attachments */}
        <div
          className="flex flex-wrap items-center gap-1.5 text-[11px] pl-[2px] pr-0 pt-0 pb-0 w-full max-w-full min-w-0 border-0 text-left [font-family:Georgia] italic no-underline"
          ref={filePickerRef}
        >
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowFilePicker((v) => !v)}
              className="px-2 py-0.5 rounded border flex items-center gap-1 hover:bg-[var(--hce-surface)]"
              style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
            >
              <Paperclip className="w-3 h-3" />
              <span>Add Context</span>
            </button>

            {showFilePicker && (
              <div
                className="absolute bottom-full left-0 mb-1 w-64 max-h-56 overflow-y-auto rounded border shadow-xl z-40 py-1"
                style={{
                  backgroundColor: 'var(--hce-surface)',
                  borderColor: 'var(--hce-border)',
                }}
              >
                <div
                  className="px-2.5 py-1 border-b flex items-center justify-between text-[10px]"
                  style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
                >
                  <span>Select multiple workspace files</span>
                  <button
                    type="button"
                    onClick={() => setShowFilePicker(false)}
                    className="font-semibold hover:underline"
                    style={{ color: 'var(--hce-accent)' }}
                  >
                    Done
                  </button>
                </div>
                {allPaths.length === 0 ? (
                  <div className="px-2.5 py-2 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                    No files in workspace yet
                  </div>
                ) : (
                  allPaths.map((p) => {
                    const selected = attachedWorkspaceFiles.includes(p);
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          setAttachedWorkspaceFiles((prev) =>
                            prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]
                          );
                        }}
                        className="w-full px-2.5 py-1 text-left text-[11px] font-mono-code flex items-center justify-between hover:bg-[var(--hce-surface-hover)]"
                      >
                        <span className="truncate">{p}</span>
                        {selected && <Check className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />}
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {activeFilePath && (
            <button
              type="button"
              onClick={() => setIncludeActive((v) => !v)}
              className="px-2 py-0.5 rounded border truncate max-w-[150px]"
              style={{
                borderColor: includeActive ? 'var(--hce-accent)' : 'var(--hce-border)',
                backgroundColor: includeActive ? 'var(--hce-accent-soft)' : 'transparent',
                color: includeActive ? 'var(--hce-text)' : 'var(--hce-text-muted)',
              }}
              title="Toggle active editor file context"
            >
              {activeFilePath.split('/').pop()} {includeActive ? '✓' : ''}
            </button>
          )}

          {attachedWorkspaceFiles
            .filter((f) => f !== activeFilePath || !includeActive)
            .map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setAttachedWorkspaceFiles((prev) => prev.filter((x) => x !== f))}
                className="px-2 py-0.5 rounded border flex items-center gap-1 font-mono-code"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
              >
                <span className="truncate max-w-[110px]">{f.split('/').pop()}</span>
                <X className="w-2.5 h-2.5" />
              </button>
            ))}

          {uploadedAttachments.map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => setUploadedAttachments((prev) => prev.filter((x) => x.id !== att.id))}
              className="px-2 py-0.5 rounded border flex items-center gap-1 font-mono-code"
              style={{
                borderColor: 'var(--hce-accent)',
                backgroundColor: 'var(--hce-accent-soft)',
                color: 'var(--hce-text)',
              }}
              title={`${att.name} (${Math.ceil(att.size / 1024)} KB)`}
            >
              {renderAttachmentIcon(att.category)}
              <span className="truncate max-w-[110px]">{att.name}</span>
              <X className="w-2.5 h-2.5 shrink-0" />
            </button>
          ))}
        </div>

        {(speechError || attachmentError) && (
          <div className="text-[11px]" style={{ color: 'var(--hce-danger)' }}>
            {attachmentError || speechError}
          </div>
        )}

        <div
          className="rounded border p-2 w-full max-w-full min-w-0 space-y-2"
          style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
        >
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              const pastedFiles = e.clipboardData?.files;
              if (pastedFiles && pastedFiles.length > 0) {
                e.preventDefault();
                void appendLocalAttachments(pastedFiles);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSubmit(e);
              }
            }}
            placeholder={
              isLoading
                ? 'Agent is working — type your next prompt to queue it...'
                : 'Ask HCE Agent to build, inspect, or attach files...'
            }
            aria-label="AI Agent prompt input"
            dir="auto"
            className="w-full max-w-full min-w-0 font-normal not-italic no-underline text-[#e6e9f3] text-left resize-none bg-transparent text-xs outline-none leading-[22px] overflow-y-auto"
            style={{
              height: `${effectiveComposerHeight}px`,
            }}
          />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                title="Attach documents (.docx, .pptx, .xlsx, PDF), photos, videos, HTML/CSS, or code files"
                aria-label="Attach Files"
                className="px-2 py-1 rounded border flex items-center gap-1.5 hover:bg-[var(--hce-surface)] transition-colors text-xs font-normal shrink-0"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Attach Files</span>
              </button>

              <button
                type="button"
                onClick={onToggleBuildMode}
                aria-pressed={buildMode}
                data-testid="build-mode-toggle"
                title={
                  buildMode
                    ? 'Build Mode On — reads files, creates folders/files, and runs build & test commands autonomously in sandbox before saving.'
                    : 'Build Mode Off — asks permission before applying edits or running build commands.'
                }
                className={`px-2 py-1 rounded border flex items-center gap-1.5 transition-colors text-xs font-medium shrink-0 ${
                  buildMode && isLoading ? 'hce-build-mode-active-sweep' : ''
                }`}
                style={{
                  borderColor: buildMode ? 'var(--hce-accent)' : 'var(--hce-border)',
                  backgroundColor:
                    buildMode && isLoading
                      ? undefined
                      : buildMode
                        ? 'var(--hce-accent-soft)'
                        : 'transparent',
                  color:
                    buildMode && isLoading ? '#ffffff' : buildMode ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                }}
              >
                {buildMode && isLoading && <span aria-hidden="true" className="hce-build-sweep-beam" />}
                <Hammer className="w-3.5 h-3.5 shrink-0" />
                <span>Build Mode</span>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleSpeechToText}
                aria-label={isListening ? 'Stop voice dictation' : 'Speech to text'}
                aria-pressed={isListening}
                title={isListening ? 'Stop listening' : 'Speech to text'}
                className="w-8 h-8 rounded-full border flex items-center justify-center transition-colors"
                style={{
                  borderColor: isListening ? 'var(--hce-danger)' : 'var(--hce-border)',
                  backgroundColor: isListening ? 'var(--hce-diff-del-bg)' : 'var(--hce-surface)',
                  color: isListening ? 'var(--hce-danger)' : 'var(--hce-text-muted)',
                }}
              >
                {isListening ? (
                  <Square className="w-3.5 h-3.5 animate-pulse" />
                ) : (
                  <Mic className="w-3.5 h-3.5" />
                )}
              </button>

              {/* Circular Send or Stop Button */}
              <div className="relative w-9 h-9 flex items-center justify-center">
                {isLoading && (
                  <svg
                    className="absolute inset-0 w-9 h-9 animate-spin pointer-events-none"
                    viewBox="0 0 36 36"
                    aria-hidden="true"
                  >
                    <circle
                      cx="18"
                      cy="18"
                      r="16"
                      fill="none"
                      stroke="var(--hce-border)"
                      strokeWidth="2"
                    />
                    <circle
                      cx="18"
                      cy="18"
                      r="16"
                      fill="none"
                      stroke="var(--hce-accent)"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeDasharray="62 38"
                    />
                  </svg>
                )}
                {isLoading ? (
                  <button
                    type="button"
                    onClick={onCancelRun}
                    disabled={isCancelling}
                    aria-label="Stop AI Agent task"
                    title="Stop current task and preserve completed work"
                    data-testid="agent-stop-button"
                    className="w-7 h-7 rounded-full text-white flex items-center justify-center transition-all hover:opacity-90 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--hce-danger)' }}
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!canSubmit}
                    aria-label="Send message to AI Agent"
                    title="Send prompt"
                    className="w-7 h-7 rounded-full text-white flex items-center justify-center disabled:opacity-40 transition-all hover:opacity-90"
                    style={{ backgroundColor: 'var(--hce-accent)' }}
                  >
                    <ArrowUp className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </form>

      {previewShotState && (
        <ScreenshotLightboxModal
          shot={previewShotState.shot}
          allScreenshots={previewShotState.list}
          onClose={() => setPreviewShotState(null)}
        />
      )}
    </aside>
  );
};
