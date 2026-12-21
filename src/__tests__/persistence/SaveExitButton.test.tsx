// Component tests for <SaveExitButton> (REQ-052/055/088/089; WCAG 2.1 AA):
// every sync state maps to fixed copy (raw server messages never rendered),
// the button triggers the immediate flush, saving disables it with aria-busy,
// and a 409 conflict offers the explicit keep-local / use-server choice.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SaveExitButton } from '../../components/SaveExitButton';
import type { SyncSnapshot } from '../../persistence/sessionSync';

function snapshot(overrides: Partial<SyncSnapshot> = {}): SyncSnapshot {
  return {
    sessionId: '123e4567-e89b-42d3-a456-426614174000',
    state: 'idle',
    pendingUnsynced: 0,
    conflict: null,
    lastSyncedAt: null,
    lastError: null,
    ...overrides,
  };
}

afterEach(cleanup);

describe('SaveExitButton', () => {
  it.each([
    ['idle', 'Progress autosaves while you play.'],
    ['local', 'Saved on this device.'],
    ['pending', 'Saving shortly…'],
    ['saving', 'Saving…'],
    ['synced', 'Saved to your account.'],
    ['unsynced', 'Kept on this device — it will sync when you are back online.'],
    ['failed', 'Saving failed. Your progress is kept on this device.'],
    ['reauth', 'Sign in again to sync. Your game is kept on this device — nothing was lost.'],
    ['rejected', 'The server could not confirm this finish. The game stays saved and will be retried.'],
  ] as const)('renders fixed, non-silent copy for the %s state', (state, text) => {
    render(
      <SaveExitButton snapshot={snapshot({ state })} onSaveExit={() => undefined} />
    );
    expect(screen.getByRole('status')).toHaveTextContent(text);
  });

  it('never leaks raw server error text, only the fixed code message', () => {
    render(
      <SaveExitButton
        snapshot={snapshot({ state: 'failed', lastError: 'VALIDATION_FAILED' })}
        onSaveExit={() => undefined}
      />
    );
    const status = screen.getByRole('status');
    expect(status.textContent).toContain('Saving failed');
    expect(status.textContent).not.toMatch(/user@|raw server|secret/);
  });

  it('counts waiting entries while unsynced', () => {
    render(
      <SaveExitButton
        snapshot={snapshot({ state: 'unsynced', pendingUnsynced: 3 })}
        onSaveExit={() => undefined}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('(3 waiting)');
  });

  it('Save & exit invokes the immediate flush and disables while saving', async () => {
    const user = userEvent.setup();
    const onSaveExit = vi.fn();
    const { rerender } = render(
      <SaveExitButton snapshot={snapshot({ state: 'synced' })} onSaveExit={onSaveExit} />
    );
    const button = screen.getByRole('button', { name: 'Save & exit' });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(onSaveExit).toHaveBeenCalledTimes(1);

    rerender(<SaveExitButton snapshot={snapshot({ state: 'saving' })} onSaveExit={onSaveExit} />);
    expect(screen.getByRole('button', { name: 'Save & exit' })).toBeDisabled();
    expect(screen.getByRole('status').closest('[aria-busy="true"]')).not.toBeNull();
  });

  it('a conflict offers both explicit resolutions and nothing is described as lost', async () => {
    const user = userEvent.setup();
    const onResolveConflict = vi.fn();
    render(
      <SaveExitButton
        snapshot={snapshot({
          state: 'conflict',
          conflict: { serverVersion: 7, serverUpdatedAt: '2026-02-02T00:00:00.000Z' },
          lastError: 'VERSION_CONFLICT',
        })}
        onSaveExit={() => undefined}
        onResolveConflict={onResolveConflict}
      />
    );
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Choose which copy to keep — nothing is discarded');

    const group = screen.getByRole('group', { name: status.textContent });
    await user.click(screen.getByRole('button', { name: "Keep this device's version" }));
    expect(onResolveConflict).toHaveBeenCalledWith('overwrite');
    await user.click(screen.getByRole('button', { name: 'Use the saved version' }));
    expect(onResolveConflict).toHaveBeenCalledWith('server');
    expect(group).toBeInTheDocument();
  });

  it('the external disabled prop keeps the button unreachable', () => {
    render(
      <SaveExitButton
        snapshot={snapshot({ state: 'idle' })}
        onSaveExit={() => undefined}
        disabled
      />
    );
    expect(screen.getByRole('button', { name: 'Save & exit' })).toBeDisabled();
  });
});
