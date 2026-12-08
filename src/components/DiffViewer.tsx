import React, { useMemo } from 'react';
import { computeLineDiff } from '../utils/diffEngine';

interface DiffViewerProps {
  title: string;
  originalText: string;
  modifiedText: string;
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  title,
  originalText,
  modifiedText,
}) => {
  const diff = useMemo(
    () => computeLineDiff(originalText, modifiedText),
    [originalText, modifiedText]
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--hce-bg)' }}>
      <div
        className="px-4 py-2 border-b flex items-center justify-between text-xs shrink-0"
        style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-surface)' }}
      >
        <span className="font-medium truncate">{title}</span>
        <div className="flex items-center gap-3 font-mono-code text-[11px] shrink-0">
          <span style={{ color: 'var(--hce-success)' }}>+{diff.additions}</span>
          <span style={{ color: 'var(--hce-danger)' }}>-{diff.deletions}</span>
          {diff.truncated && (
            <span style={{ color: 'var(--hce-warning)' }}>Showing first 500 lines</span>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-auto font-mono-code text-xs leading-6">
        {diff.lines.length === 0 ? (
          <div className="p-6 text-center" style={{ color: 'var(--hce-text-muted)' }}>
            No differences detected.
          </div>
        ) : (
          <table className="w-full border-collapse">
            <tbody>
              {diff.lines.map((line, idx) => {
                const bg =
                  line.type === 'add'
                    ? 'var(--hce-diff-add-bg)'
                    : line.type === 'remove'
                      ? 'var(--hce-diff-del-bg)'
                      : 'transparent';
                const marker = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
                const markerColor =
                  line.type === 'add'
                    ? 'var(--hce-success)'
                    : line.type === 'remove'
                      ? 'var(--hce-danger)'
                      : 'var(--hce-text-muted)';
                return (
                  <tr key={idx} style={{ backgroundColor: bg }}>
                    <td
                      className="w-12 px-2 text-right select-none opacity-50"
                      style={{ color: 'var(--hce-text-muted)' }}
                    >
                      {line.oldLine ?? ''}
                    </td>
                    <td
                      className="w-12 px-2 text-right select-none opacity-50 border-r"
                      style={{ color: 'var(--hce-text-muted)', borderColor: 'var(--hce-border)' }}
                    >
                      {line.newLine ?? ''}
                    </td>
                    <td className="w-6 text-center select-none font-bold" style={{ color: markerColor }}>
                      {marker}
                    </td>
                    <td className="pr-4 whitespace-pre">{line.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
