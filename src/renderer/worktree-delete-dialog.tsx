import { useEffect, useRef, useState } from 'react';
import type { WorktreeDeletionPreview } from '../shared/workbench';
import { useT } from './i18n';
import { Modal } from './ui';

export function WorktreeDeleteDialog({
  id,
  unsaved,
  onClose,
  onDeleted,
}: {
  id: string;
  unsaved: string[];
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useT();
  const [plan, setPlan] = useState<WorktreeDeletionPreview>();
  const [typedBranch, setTypedBranch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitted = useRef(false);
  useEffect(() => {
    let current = true;
    void window.yispace.call<WorktreeDeletionPreview>('terminal.worktree.preview', id).then(
      (result) => {
        if (current) setPlan(result);
      },
      (reason) => {
        if (current) setError(reason.message);
      },
    );
    return () => {
      current = false;
    };
  }, [id]);
  const atRisk = plan && (plan.dirty || plan.unmerged || unsaved.length > 0);
  const ready = plan && !busy && !error && (!atRisk || typedBranch === plan.branch);
  async function confirm() {
    if (!ready || !plan || submitted.current) return;
    submitted.current = true;
    setBusy(true);
    try {
      await window.yispace.call('terminal.worktree.delete', { id, token: plan.token, typedBranch });
      onDeleted();
    } catch (reason) {
      setError((reason as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal
      title={t('app.worktree.title')}
      className="worktree-deletion"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="workbench-form" data-i18n-ignore>
        {!plan && !error && <p role="status">{t('common.loading')}</p>}
        {plan && (
          <>
            <dl>
              <dt>{t('app.worktree.session')}</dt>
              <dd>{plan.name}</dd>
              <dt>{t('app.worktree.path')}</dt>
              <dd>{plan.path}</dd>
              <dt>{t('app.worktree.branch')}</dt>
              <dd>{plan.branch}</dd>
            </dl>
            <p>{t('app.worktree.warning')}</p>
            {atRisk && !error && (
              <>
                <div role="alert">
                  {plan.dirty && <p>{t('app.worktree.dirty')}</p>}
                  {plan.unmerged && <p>{t('app.worktree.unmerged')}</p>}
                  {!!unsaved.length && <p>{t('app.worktree.unsaved', { files: unsaved.join(', ') })}</p>}
                </div>
                <label>
                  {t('app.worktree.typeBranch', { branch: plan.branch })}
                  <input
                    value={typedBranch}
                    disabled={busy}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setTypedBranch(event.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="button-row">
          <button autoFocus disabled={busy} onClick={onClose}>
            {t(error ? 'common.close' : 'common.cancel')}
          </button>
          {!error && (
            <button className="danger" disabled={!ready} onClick={confirm}>
              {t(busy ? 'common.pleaseWait' : 'app.worktree.confirm')}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
