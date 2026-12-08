import React from 'react';
import {
  Blocks,
  Bot,
  CircleUserRound,
  Files,
  GitBranch,
  Search,
  Settings,
} from 'lucide-react';
import type { GitAccount, SidebarView } from '../types/ide';

interface ActivityBarProps {
  activeView: SidebarView;
  showLeftSidebar: boolean;
  showAgentPanel: boolean;
  modifiedCount: number;
  pendingProposalsCount: number;
  gitAccount: GitAccount | null;
  onSelectSidebarView: (view: SidebarView) => void;
  onToggleAgentPanel: () => void;
  onOpenAccounts: () => void;
  onOpenSettings: () => void;
}

export const ActivityBar: React.FC<ActivityBarProps> = ({
  activeView,
  showLeftSidebar,
  showAgentPanel,
  modifiedCount,
  pendingProposalsCount,
  gitAccount,
  onSelectSidebarView,
  onToggleAgentPanel,
  onOpenAccounts,
  onOpenSettings,
}) => {
  const navItems: Array<{
    id: SidebarView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { id: 'explorer', label: 'Explorer (Ctrl+Shift+E)', icon: <Files className="w-5 h-5" /> },
    { id: 'search', label: 'Search Across Files (Ctrl+Shift+F)', icon: <Search className="w-5 h-5" /> },
    {
      id: 'scm',
      label: 'Source Control (Ctrl+Shift+G)',
      icon: <GitBranch className="w-5 h-5" />,
      badge: modifiedCount > 0 ? modifiedCount : undefined,
    },
    { id: 'extensions', label: 'Extensions (Ctrl+Shift+X)', icon: <Blocks className="w-5 h-5" /> },
  ];

  return (
    <aside
      aria-label="Activity Bar"
      className="w-12 flex flex-col items-center justify-between py-2 border-r shrink-0 select-none"
      style={{
        backgroundColor: 'var(--hce-chrome)',
        borderColor: 'var(--hce-border)',
      }}
    >
      <div className="flex flex-col items-center gap-1 w-full">
        {navItems.map((item) => {
          const isActive = showLeftSidebar && activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSidebarView(item.id)}
              aria-label={item.label}
              title={item.label}
              className="relative w-full h-11 flex items-center justify-center transition-colors hover:bg-[var(--hce-surface)]"
              style={{
                color: isActive ? 'var(--hce-text)' : 'var(--hce-text-muted)',
              }}
            >
              {isActive && (
                <span
                  className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r"
                  style={{ backgroundColor: 'var(--hce-accent)' }}
                />
              )}
              {item.icon}
              {item.badge !== undefined && (
                <span
                  className="absolute bottom-1.5 right-1.5 min-w-4 h-4 px-1 rounded-full text-[10px] font-semibold flex items-center justify-center text-white font-mono-code"
                  style={{ backgroundColor: 'var(--hce-accent)' }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col items-center gap-1 w-full">
        <button
          type="button"
          onClick={onToggleAgentPanel}
          aria-label="HCE AI Agent (Ctrl+Shift+A)"
          title="HCE AI Agent (Ctrl+Shift+A)"
          className="relative w-full h-11 flex items-center justify-center transition-colors hover:bg-[var(--hce-surface)]"
          style={{
            color: showAgentPanel ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
          }}
        >
          <Bot className="w-5 h-5" />
          {pendingProposalsCount > 0 && (
            <span
              className="absolute top-1.5 right-1.5 min-w-4 h-4 px-1 rounded-full text-[10px] font-semibold flex items-center justify-center text-white font-mono-code"
              style={{ backgroundColor: 'var(--hce-warning)' }}
            >
              {pendingProposalsCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenAccounts}
          aria-label={gitAccount ? `Accounts (Signed in as ${gitAccount.login})` : 'Accounts (Sign in to GitHub)'}
          title={gitAccount ? `Signed in as @${gitAccount.login} (GitHub)` : 'Accounts — Sign in to GitHub'}
          className="relative w-full h-11 flex items-center justify-center transition-colors hover:bg-[var(--hce-surface)]"
          style={{ color: gitAccount ? 'var(--hce-text)' : 'var(--hce-text-muted)' }}
        >
          {gitAccount?.avatarUrl ? (
            <img
              src={gitAccount.avatarUrl}
              alt={gitAccount.login}
              className="w-6 h-6 rounded-full border object-cover"
              style={{ borderColor: 'var(--hce-accent)' }}
            />
          ) : (
            <CircleUserRound className="w-5 h-5" />
          )}
          {gitAccount && (
            <span
              className="absolute bottom-2 right-2 w-2 h-2 rounded-full ring-2 ring-[var(--hce-chrome)]"
              style={{ backgroundColor: 'var(--hce-success)' }}
            />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings (Ctrl+,)"
          title="Settings (Ctrl+,)"
          className="w-full h-11 flex items-center justify-center transition-colors hover:bg-[var(--hce-surface)]"
          style={{ color: 'var(--hce-text-muted)' }}
        >
          <Settings className="w-5 h-5" />
        </button>
      </div>
    </aside>
  );
};
