import { memo } from 'react';
import { Archive, Loader2 } from 'lucide-react';
import type { TFunction } from 'i18next';

import { LLMProviderLogo, Tooltip, buttonVariants } from '@/shared/ui';
import { cn } from '@/shared/utils';
import type { ProjectSession, SessionSelectOptions, SessionWithProvider } from '@/shared/types';
import { useCompactSidebar } from '@/modules/sidebar/hooks/useCompactSidebar';
import { PROVIDER_LABELS, createSessionViewModel, formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';

type SidebarChildSessionItemProps = {
  /** A child summary converted by `childSessionToSession`: tagged with its own provider and project. */
  session: SessionWithProvider;
  selectedSession: ProjectSession | null;
  /** A turn is in flight. */
  isProcessing: boolean;
  /** The turn ended but work it launched still runs. */
  hasBackgroundWork: boolean;
  currentTime: Date;
  /**
   * Opens the session; the second argument is the projectId the session
   * belongs to, which may not be the listing project. The compact layout asks
   * for the drawer to close, as a normal row does by selecting its project.
   */
  onSessionSelect: (session: SessionWithProvider, projectId: string, options?: SessionSelectOptions) => void;
  /**
   * Archives a finished child without opening it. Offered only while the
   * child has no work in progress, so a running worker cannot be archived
   * from the tree.
   */
  onArchiveSession?: (sessionId: string) => void;
  t: TFunction;
};

/**
 * One child session under the session that started it, rendered by
 * SidebarProjectSessions. Children often run in another project and on
 * another provider, so the row shows its own provider and mostly opens the
 * session (renaming and the rest happen once it is open). A child with no
 * work in progress is muted, so finished workers read as done, and can be
 * archived straight from the row when an archive handler is given.
 */
function SidebarChildSessionItem({
  session,
  selectedSession,
  isProcessing,
  hasBackgroundWork,
  currentTime,
  onSessionSelect,
  onArchiveSession,
  t,
}: SidebarChildSessionItemProps) {
  const isCompact = useCompactSidebar();
  const sessionView = createSessionViewModel(session, currentTime, t);
  const isSelected = selectedSession?.id === session.id;
  const isRunning = isProcessing || hasBackgroundWork;
  const age = formatCompactAge(sessionView.sessionTime, currentTime);
  const projectPath = typeof session.projectPath === 'string' ? session.projectPath : '';
  const providerLabel = PROVIDER_LABELS[session.__provider] ?? session.__provider;
  // The turn ended but work it launched still runs: not done, so not muted,
  // and marked the way normal session rows mark it.
  const showBackgroundIndicator = hasBackgroundWork && !isProcessing;
  const backgroundLabel = t('tooltips.backgroundWorkIndicator', { defaultValue: 'Background work running' });
  const finishedLabel = age
    ? t('sessions.childSessionFinished', { age, defaultValue: 'Finished · last active {{age}}' })
    : null;
  const canArchive = !isRunning && Boolean(onArchiveSession);
  const archiveLabel = t('sessions.archiveChildSession', {
    session: sessionView.sessionName,
    defaultValue: 'Archive child session {{session}}',
  });

  // The archive button sits beside the link, not inside it: a button nested in
  // an anchor is invalid HTML and would also start the link's navigation.
  return (
    <div className="group relative flex min-w-0 items-center">
      <a
        href={`/session/${session.id}`}
        data-child-session-id={session.id}
        data-child-session-state={isRunning ? 'running' : 'idle'}
        aria-current={isSelected ? 'page' : undefined}
        title={projectPath ? `${sessionView.sessionName}\n${providerLabel} · ${projectPath}` : `${sessionView.sessionName}\n${providerLabel}`}
        className={cn(
          buttonVariants({ variant: 'ghost' }),
          'h-auto w-full min-w-0 justify-start rounded-md border border-transparent bg-transparent px-1.5 text-left font-normal transition-colors duration-150',
          isCompact ? 'min-h-10 py-2' : 'py-1',
          isSelected ? 'border-primary/20 bg-primary/5' : 'hover:bg-accent/50',
          !isRunning && !isSelected && 'opacity-60 hover:opacity-100',
          // Leave room for the archive button so it never covers the age.
          canArchive && (isCompact ? 'pr-9' : 'group-focus-within:pr-7 group-hover:pr-7'),
        )}
        // Left-click keeps in-app navigation; modified clicks use the href.
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onSessionSelect(session, session.__projectId ?? '', isCompact ? { closeSidebar: true } : undefined);
        }}
      >
        <div className="flex w-full min-w-0 items-center gap-1.5">
          <div
            className={cn(
              'flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md',
              isSelected ? 'bg-primary/10' : 'bg-muted/50',
            )}
          >
            <LLMProviderLogo provider={session.__provider} className="h-3 w-3" />
          </div>
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-sm',
              isRunning ? 'text-foreground' : 'text-muted-foreground',
            )}
          >
            {sessionView.sessionName}
          </span>
          {isProcessing ? (
            <Tooltip content={t('tooltips.processingSessionIndicator', 'Processing session')} position="top">
              <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground" data-child-session-running="">
                <Loader2 className="h-3 w-3 animate-spin" />
              </span>
            </Tooltip>
          ) : showBackgroundIndicator ? (
            <Tooltip content={backgroundLabel} position="top">
              <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center" data-child-session-background="">
                <span role="status" aria-label={backgroundLabel} className="h-2 w-2 animate-pulse rounded-full bg-purple-500 dark:bg-purple-400" />
              </span>
            </Tooltip>
          ) : age ? (
            <Tooltip content={finishedLabel} position="top">
              <span className="ml-auto flex-shrink-0 text-[11px] text-muted-foreground" data-child-session-finished="">{age}</span>
            </Tooltip>
          ) : null}
        </div>
      </a>
      {canArchive && (
        <button
          type="button"
          data-child-session-archive=""
          aria-label={archiveLabel}
          title={archiveLabel}
          className={cn(
            'absolute right-1 top-1/2 flex -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            isCompact ? 'h-8 w-8' : 'h-5 w-5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
          )}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onArchiveSession?.(session.id);
          }}
        >
          <Archive className="h-3 w-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export default memo(SidebarChildSessionItem);
