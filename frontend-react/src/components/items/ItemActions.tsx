/**
 * Phase 4 S2 — item-level actions for a conversation or a project.
 *
 * These lived inside `Sidebar.tsx`, with the menu in the row and the rename /
 * delete dialogs lifted to the sidebar root. That shape only works for one
 * host: any other place that lists a chat — Search, Home, a project page —
 * would have to rebuild both dialogs to offer the same actions, and a chat you
 * can find but cannot delete is a rail you have not actually replaced.
 *
 * So each component owns its whole interaction: trigger, menu, and the dialogs
 * the menu opens. A host renders one element and gets the behaviour. The
 * dialogs are per-row state, which is cheap — Radix only mounts the content
 * while it is open — and it is what makes the actions portable.
 */

import { useState, type ReactNode } from 'react';
import {
  MoreHorizontal, Trash2, FolderInput, FolderMinus, Folder, AlertCircle, Pencil, Star, CircleDollarSign,
} from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub,
  DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useNotifications } from '@/stores/notifications';
import { hideWhileDeleting, useConversations, type ConversationSummary } from '@/stores/conversations';
import { useProjects, type Project } from '@/stores/projects';
import { useUI } from '@/stores/ui';

/** Hover-reveal in a list; stays visible once focused, so the keyboard reaches it. */
const TRIGGER_CLASS =
  'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 ' +
  'p-1 rounded hover:bg-bg-hover text-text-muted hover:text-text-secondary shrink-0';

function ActionsTrigger({ label, className }: { label: string; className?: string }) {
  return (
    <DropdownMenuTrigger asChild>
      <button type="button" aria-label={label} className={cn(TRIGGER_CLASS, className)}>
        <MoreHorizontal size={14} />
      </button>
    </DropdownMenuTrigger>
  );
}

/**
 * Confirm-and-run for a destructive action. It keeps the failure on screen
 * instead of closing: a delete that silently did nothing is worse than one
 * that says why it could not.
 */
function ConfirmDeleteDialog({
  open, onOpenChange, title, body, onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  body: ReactNode;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => { setError(null); onOpenChange(false); };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) close(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-text-secondary">{body}</p>
        {error && (
          <div className="flex items-start gap-2 rounded-md border border-error/30 bg-error/5 p-3">
            <AlertCircle size={14} className="text-error shrink-0 mt-0.5" />
            <p className="text-sm text-error">{error}</p>
          </div>
        )}
        <DialogFooter>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            className="px-3 py-1.5 text-sm rounded text-text-muted hover:bg-bg-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void run()}
            disabled={busy}
            className="px-3 py-1.5 text-sm rounded bg-error text-primary-foreground hover:bg-error/90 disabled:opacity-50"
          >
            {busy ? 'Deleting…' : 'Delete'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Single-field rename. Enter saves, so the mouse is optional.
 *
 * Failures stay on screen, exactly as ConfirmDeleteDialog above has always
 * done. This one used to `await onSave(name)` and close regardless — so a
 * rename that the backend rejected closed the dialog, put the old name back in
 * the row, threw the typed name away, and reported nothing anywhere. Both
 * things a rename dialog can do — chats and projects — went through here.
 */
export function RenameDialog({
  open, onOpenChange, title, label, initial, onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Names the field, distinctly from the dialog heading. */
  label: string;
  initial: string;
  onSave: (name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const name = draft.trim();
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(name);
      onOpenChange(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      // Not dismissible mid-write, same as the delete dialog: closing while the
      // save is in flight leaves the person with no idea which name won.
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) { setDraft(initial); setError(null); }
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="sm:max-w-sm"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>('input')?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
          placeholder={label}
          aria-label={label}
          className="w-full rounded-md border border-bg-hover bg-bg-primary px-3 py-2 text-sm text-text-primary outline-hidden focus:ring-1 focus:ring-brand placeholder:text-text-muted"
        />
        {error && (
          <div className="flex items-start gap-2 rounded-md border border-error/30 bg-error/5 p-3">
            <AlertCircle size={14} className="text-error shrink-0 mt-0.5" />
            <p className="text-sm text-error">{error}</p>
          </div>
        )}
        <DialogFooter>
          <button
            onClick={() => onOpenChange(false)}
            disabled={busy}
            className="px-3 py-1.5 text-sm rounded text-text-muted hover:bg-bg-hover disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={() => void save()}
            disabled={!draft.trim() || busy}
            className="px-3 py-1.5 text-sm rounded bg-brand text-on-brand disabled:opacity-40"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Actions for one conversation: move it into a project, take it out, delete it.
 *
 * Which project the chat sits in is looked up, not passed in. A host that
 * lists chats without a project tree — Search, Home — has no way to know, and
 * "Remove from project" has to work there too, or a chat can get stuck inside
 * a container only the sidebar could open.
 */
/**
 * Delete now, with Undo, instead of "Are you sure?".
 *
 * A confirmation dialog stops everyone to protect the rare mistake; an undo
 * lets everyone through and still catches the mistake. The chat leaves the list
 * at once and is really deleted when the toast ends. Undo in that window puts it
 * back untouched. If the app closes inside the window the chat survives, which
 * is the safe way round.
 */
const UNDO_MS = 5_000;
function deleteChatWithUndo(id: string, title: string) {
  const store = useConversations.getState();
  if (store.currentId === id) store.newChat();
  // Hidden from every list read until the delete lands or is undone.
  hideWhileDeleting(id, true);
  useConversations.setState((s) => ({ list: s.list.filter((c) => c.id !== id) }));
  const timer = setTimeout(() => {
    // A delete that fails puts the chat back and says why, instead of leaving
    // it gone from the list and still on disk.
    useConversations.getState().delete(id).then(
      () => hideWhileDeleting(id, false),
      (err: unknown) => {
        hideWhileDeleting(id, false);
        useNotifications.getState().push('error', 'Could not delete the chat', err instanceof Error ? err.message : String(err));
        void useConversations.getState().refresh();
      },
    );
  }, UNDO_MS);
  useNotifications.getState().push('info', 'Chat deleted', title || undefined, {
    label: 'Undo',
    run: () => { clearTimeout(timer); hideWhileDeleting(id, false); void useConversations.getState().refresh(); },
  });
}

export function ConversationActions({
  conv, side = 'right', align = 'start', className, onSpendingLimit,
}: {
  conv: Pick<ConversationSummary, 'id' | 'title'>;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string;
  /** The chat header's "Spending limit" (24 Nov: it was a "$" button beside the menu). */
  onSpendingLimit?: () => void;
}) {
  const projects = useProjects((s) => s.list);
  const starred = useUI((s) => s.starredChats.includes(conv.id));
  const [renaming, setRenaming] = useState(false);

  const parent = projects.find((p) => p.conversation_ids.includes(conv.id)) ?? null;

  return (
    <>
      <DropdownMenu
        onOpenChange={(open) => {
          // The projects store is only refreshed by Chat/Projects pages; a
          // menu opened from the sidebar before visiting either saw an empty
          // list and a disabled "Add to project" (Darius, 2026-08-24).
          // Refresh on every open — cheap, and the submenu is always live.
          if (open) void useProjects.getState().refresh();
        }}
      >
        <ActionsTrigger label="Chat options" className={className} />
        <DropdownMenuContent side={side} align={align}>
          <DropdownMenuItem onClick={() => useUI.getState().toggleStar(conv.id)}>
            <Star size={14} />
            {starred ? 'Unstar' : 'Star'}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            <Pencil size={14} />
            Rename
          </DropdownMenuItem>
          {onSpendingLimit && (
            <DropdownMenuItem onClick={onSpendingLimit}>
              <CircleDollarSign size={14} />
              Spending limit
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {parent ? (
            <DropdownMenuItem
              onClick={() => void useProjects.getState().removeChat(parent.id, conv.id)}
            >
              <FolderMinus size={14} />
              Remove from project
            </DropdownMenuItem>
          ) : (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={projects.length === 0}>
                <FolderInput size={14} />
                {projects.length === 0 ? 'No projects yet' : 'Add to project'}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {projects.map((p) => (
                  <DropdownMenuItem
                    key={p.id}
                    onClick={() => void useProjects.getState().addChat(p.id, conv.id)}
                  >
                    <Folder size={14} />
                    {p.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => deleteChatWithUndo(conv.id, conv.title)}
            className="text-error focus:text-error"
          >
            <Trash2 size={14} />
            Delete chat
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Built only while open: every sidebar row carried a whole dialog, and
          the list redraws after every reply (191 ms of a 40 s profile, 1 Nov).
          Opened fresh, it also starts from the chat's current title, not the
          one it had when the row first drew. */}
      {renaming && (
        <RenameDialog
          open
          onOpenChange={setRenaming}
          title="Rename chat"
          label="Chat name"
          initial={conv.title}
          onSave={(title) => useConversations.getState().rename(conv.id, title)}
        />
      )}
    </>
  );
}

/** Actions for one project: rename it, or delete it with everything inside. */
export function ProjectActions({
  project, side = 'right', align = 'start', className,
}: {
  project: Pick<Project, 'id' | 'name'>;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  className?: string;
}) {
  const [renaming, setRenaming]           = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <>
      <DropdownMenu>
        <ActionsTrigger label="Project options" className={className} />
        <DropdownMenuContent side={side} align={align}>
          <DropdownMenuItem onClick={() => setRenaming(true)}>Rename</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setConfirmDelete(true)}
            className="text-error focus:text-error"
          >
            <Trash2 size={14} />
            Delete project
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <RenameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title="Rename Project"
        label="Project name"
        initial={project.name}
        onSave={(name) => useProjects.getState().rename(project.id, name)}
      />

      <ConfirmDeleteDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this project?"
        body={<>This permanently deletes <span className="text-text-primary">{project.name || 'the project'}</span> and every conversation inside it, with the copies of its files (your originals stay where they are). This can&apos;t be undone.</>}
        onConfirm={() => useProjects.getState().delete(project.id)}
      />
    </>
  );
}
