import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Compass,
  Copy,
  Gift,
  PartyPopper,
  RotateCcw,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import {
  LEARNING_MANIFESTO_AUTHOR,
  LEARNING_MANIFESTO_QUOTE,
  LEARNING_PRIZE_COUPON_VALID_DAYS,
  LEARNING_TASKS,
  LEARNING_TIERS,
  formatLearningCouponTime,
  getLearningSummary,
  type LearningPrizeCoupon,
  type LearningState,
} from '../shared/learning';
import { Modal } from './ui';
import { useI18n } from './i18n';
import {
  acceptLearningQuest,
  dismissLearningCelebration,
  markLearningPrizeViewed,
  retryLearningTask,
  selectLearningTask,
  useLearningCelebrations,
} from './learning-tracker';
import './learning.css';

export function LearningSidebarEntry({
  learning,
  selected,
  onSelect,
}: {
  learning?: LearningState;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  const accepted = Boolean(learning?.accepted);
  const { completedCount, totalCount, percent, allCompleted } = getLearningSummary(learning);
  return (
    <div className="settings-sidebar-footer">
      <button
        type="button"
        aria-label={t('settings.tab.learning')}
        className={`learning-sidebar-btn${selected ? ' selected' : ''}${accepted && allCompleted ? ' all-done' : ''}`}
        onClick={onSelect}
      >
        <span className="learning-sidebar-top">
          <span className="learning-sidebar-label">
            <Trophy size={15} aria-hidden="true" />
            <span>{t('settings.tab.learning')}</span>
          </span>
          <span className="learning-sidebar-count">
            {!accepted ? t('settings.learning.pending') : allCompleted ? t('settings.learning.cleared') : `${completedCount}/${totalCount}`}
          </span>
        </span>
        <span className="learning-sidebar-track" aria-hidden="true">
          <span className="learning-sidebar-fill" style={{ width: `${accepted ? percent : 0}%` }} />
        </span>
      </button>
    </div>
  );
}

export function LearningChecklistPanel({
  learning,
  onClose,
  onChanged,
}: {
  learning?: LearningState;
  onClose?: () => void;
  onChanged: () => Promise<void> | void;
}) {
  const { t, translateText } = useI18n();
  const [submitting, setSubmitting] = useState(false);
  const [prizeModalOpen, setPrizeModalOpen] = useState(false);
  const [localCoupon, setLocalCoupon] = useState<LearningPrizeCoupon | undefined>(
    learning?.prizeCoupon,
  );
  const [couponCopied, setCouponCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const accepted = Boolean(learning?.accepted);
  const { totalCount, completedCount, percent, allCompleted, completedTasks, completedSteps } =
    getLearningSummary(learning);
  const prizeCoupon = learning?.prizeCoupon ?? localCoupon;
  const prizeUnlocked = allCompleted || Boolean(prizeCoupon);

  useEffect(() => {
    if (learning?.prizeCoupon) {
      setLocalCoupon(learning.prizeCoupon);
    }
  }, [learning?.prizeCoupon]);

  useEffect(() => () => clearTimeout(copyTimerRef.current), []);

  const selectedTask =
    LEARNING_TASKS.find((task) => task.code === learning?.selectedTaskCode) ?? LEARNING_TASKS[0];

  async function handleAccept() {
    if (submitting) return;
    setSubmitting(true);
    try {
      await acceptLearningQuest();
      await onChanged();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSelect(code: string) {
    await selectLearningTask(code);
    await onChanged();
  }

  async function handleRetry(code: string) {
    await retryLearningTask(code);
    await onChanged();
  }

  async function handleOpenPrize() {
    setCouponCopied(false);
    setPrizeModalOpen(true);
    const updated = await markLearningPrizeViewed();
    if (updated?.prizeCoupon) {
      setLocalCoupon(updated.prizeCoupon);
    }
    await onChanged();
  }

  async function handleCopyCoupon(code: string) {
    try {
      await window.yispace.call('clipboard.write', code);
    } catch {
      try {
        await navigator.clipboard.writeText(code);
      } catch {
        return;
      }
    }
    setCouponCopied(true);
    clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCouponCopied(false), 1800);
  }

  if (!accepted) {
    return (
      <div className="learning-panel" data-testid="learning-challenge-gate">
        <header className="learning-header">
          <div className="learning-header-titles">
            <h2>学习清单</h2>
            <p>开启你的 AI 时代自主探索之旅</p>
          </div>
        </header>

        <div className="learning-gate-body">
          <span className="learning-gate-eyebrow">
            <Sparkles size={14} aria-hidden="true" />
            {t('settings.learning.gateEyebrow', { count: LEARNING_TASKS.length })}
          </span>

          <blockquote className="learning-manifesto">
            <p>“{translateText(LEARNING_MANIFESTO_QUOTE)}”</p>
            <footer>—— {translateText(LEARNING_MANIFESTO_AUTHOR)}</footer>
          </blockquote>

          <div className="learning-home-tiers">
            {LEARNING_TIERS.map((tier) => {
              const count = LEARNING_TASKS.filter((task) => task.tier === tier.id).length;
              return (
                <div key={tier.id} className="learning-home-tier">
                  <div className="learning-home-tier-head">
                    <strong>{translateText(tier.label)}</strong>
                    <span>{t('settings.learning.tierCount', { count })}</span>
                  </div>
                  <small>{translateText(tier.subtitle)}</small>
                </div>
              );
            })}
          </div>

          <div className="learning-home-prize-strip">
            <Gift size={18} aria-hidden="true" />
            <span>
              {t('settings.learning.prizeBanner', { count: LEARNING_TASKS.length })}
            </span>
          </div>

          <div className="learning-home-actions">
            {onClose && (
              <button
                type="button"
                className="settings-subtle-btn learning-defer-btn"
                disabled={submitting}
                onClick={onClose}
              >
                后续我再研究看看
              </button>
            )}
            <button
              type="button"
              className="primary learning-accept-btn"
              disabled={submitting}
              onClick={() => void handleAccept()}
            >
              <Trophy size={16} aria-hidden="true" />
              {submitting ? '正在开启…' : '接受挑战'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedDone = Boolean(completedTasks[selectedTask.code]);
  const selectedDoneSteps = selectedTask.steps.filter((step) =>
    Boolean(completedSteps[step.id]),
  ).length;

  return (
    <div className="learning-panel" data-testid="learning-checklist-panel">
      <header className="learning-header">
        <div className="learning-header-titles">
          <h2>学习清单</h2>
          <p>自主探索与驾驭 YiSpace 核心工作流，全部通关解锁神秘大奖</p>
        </div>

        <div className="learning-header-aside">
          <div className="learning-overall-pill">
            <span className="learning-overall-label">
              <Gift size={13} aria-hidden="true" />
              <span>总进度</span>
              <b>
                {completedCount}/{totalCount}
              </b>
            </span>
            <div
              className="learning-progress-bar"
              role="progressbar"
              aria-label="学习清单总进度"
              aria-valuemin={0}
              aria-valuemax={totalCount}
              aria-valuenow={completedCount}
            >
              <div className="learning-progress-fill" style={{ width: `${percent}%` }} />
            </div>
          </div>

          {prizeUnlocked && (
            <button
              type="button"
              className="learning-prize-unlock-btn"
              onClick={() => void handleOpenPrize()}
            >
              <Trophy size={14} aria-hidden="true" />
              获取神秘大奖
            </button>
          )}
        </div>
      </header>

      <div className="learning-split">
        <nav className="learning-master-list" aria-label="学习任务列表">
          {LEARNING_TIERS.map((tier) => {
            const tasks = LEARNING_TASKS.filter((task) => task.tier === tier.id);
            const tierDone = tasks.filter((task) => Boolean(completedTasks[task.code])).length;
            return (
              <div key={tier.id} className="learning-group" role="group" aria-label={tier.label}>
                <div className="learning-group-head">
                  <span>{tier.label}</span>
                  <span className="learning-group-ratio">
                    {tierDone}/{tasks.length}
                  </span>
                </div>
                {tasks.map((task) => {
                  const isDone = Boolean(completedTasks[task.code]);
                  const isSelected = selectedTask.code === task.code;
                  return (
                    <button
                      key={task.code}
                      type="button"
                      data-task-code={task.code}
                      aria-current={isSelected ? 'true' : undefined}
                      className={`learning-master-item${isSelected ? ' is-selected' : ''}${isDone ? ' is-done' : ''}`}
                      onClick={() => void handleSelect(task.code)}
                    >
                      <span className={`learning-item-index${isDone ? ' done' : ''}`}>
                        {isDone ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : task.globalOrder}
                      </span>
                      <span className="learning-item-title">{task.title}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <section
          className="learning-detail-pane"
          data-testid="learning-task-detail"
          data-selected-code={selectedTask.code}
          aria-label="任务详情"
        >
          <div className="learning-detail-top">
            <div className="learning-detail-head">
              <h3 className="learning-detail-title">{selectedTask.title}</h3>
              {selectedDone ? (
                <span className="learning-detail-done">
                  <Check size={15} strokeWidth={2.4} aria-hidden="true" />
                  已完成
                </span>
              ) : (
                <span className="learning-detail-progress">
                  {t('settings.learning.inProgressRatio', { done: selectedDoneSteps, total: selectedTask.steps.length })}
                </span>
              )}
            </div>
            <p className="learning-detail-objective">{selectedTask.objective}</p>
          </div>

          <div className="learning-detail-section">
            <div className="learning-detail-section-head">
              <h4>挑战目标</h4>
              <p>独立完成下列探索步骤后，将自动点亮当前挑战并触发喝彩烟花</p>
            </div>
            <ol className="learning-detail-steps" aria-label={`${selectedTask.title} 步骤`}>
              {selectedTask.steps.map((step, index) => {
                const stepDone = selectedDone || Boolean(completedSteps[step.id]);
                return (
                  <li
                    key={step.id}
                    className={`learning-detail-step${stepDone ? ' done' : ''}`}
                  >
                    <div className="learning-detail-step-left">
                      <span className="learning-detail-step-dot">
                        {stepDone ? (
                          <Check size={12} strokeWidth={2.6} aria-hidden="true" />
                        ) : (
                          index + 1
                        )}
                      </span>
                      <span className="learning-detail-step-label">{step.label}</span>
                    </div>
                    <span className="learning-detail-step-tag">
                      {stepDone ? '已达成' : '待探索'}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>

          <div className="learning-detail-section">
            <div className="learning-detail-section-head">
              <h4>探索思路</h4>
            </div>
            <div className="learning-detail-clue">
              <Compass size={15} aria-hidden="true" />
              <span>{selectedTask.clue}</span>
            </div>
          </div>

          {(selectedDone || allCompleted) && (
            <div className="learning-detail-actions">
              {selectedDone && (
                <button
                  type="button"
                  className="learning-dark-action-btn"
                  aria-label="重新尝试"
                  onClick={() => void handleRetry(selectedTask.code)}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  重新尝试
                </button>
              )}
            </div>
          )}
        </section>
      </div>

      {prizeModalOpen && (
        <Modal
          title="神秘大奖 · 通关荣誉"
          className="learning-prize-modal"
          onClose={() => setPrizeModalOpen(false)}
        >
          <div className="learning-prize-modal-body" data-testid="learning-prize-modal">
            <div className="learning-prize-emblem">
              <Trophy size={32} />
            </div>
            <h3>恭喜通关 YiSpace 全部试炼！</h3>
            <p>{t('settings.learning.prizeModalLine1', { count: totalCount })}</p>

            {prizeCoupon && (
              <div className="learning-prize-coupon-card" data-testid="learning-prize-coupon">
                <div className="learning-prize-coupon-top">
                  <div className="learning-prize-coupon-title-group">
                    <span className="learning-prize-coupon-badge">
                      <Gift size={13} aria-hidden="true" />
                      {t('settings.learning.couponBadge')}
                    </span>
                    <strong className="learning-prize-coupon-name">
                      {t('settings.learning.couponTitle')}
                    </strong>
                  </div>
                  <div className="learning-prize-coupon-amount" aria-hidden="true">
                    <small>¥</small>
                    <span>20</span>
                  </div>
                </div>

                <div className="learning-prize-coupon-divider" aria-hidden="true" />

                <div className="learning-prize-coupon-code-section">
                  <span className="learning-prize-coupon-code-label">
                    {t('settings.learning.couponCodeLabel')}
                  </span>
                  <div className="learning-prize-coupon-code-row">
                    <code
                      className="learning-prize-coupon-code"
                      data-testid="learning-prize-coupon-code"
                    >
                      {prizeCoupon.code}
                    </code>
                    <button
                      type="button"
                      className="learning-prize-copy-btn"
                      onClick={() => void handleCopyCoupon(prizeCoupon.code)}
                    >
                      {couponCopied ? (
                        <Check size={13} aria-hidden="true" />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                      <span>
                        {couponCopied
                          ? t('settings.learning.couponCopied')
                          : t('settings.learning.couponCopy')}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="learning-prize-coupon-meta">
                  <span>
                    {t('settings.learning.couponValidity', {
                      days: LEARNING_PRIZE_COUPON_VALID_DAYS,
                      expiresAt: formatLearningCouponTime(prizeCoupon.expiresAt),
                    })}
                  </span>
                  {Date.now() > prizeCoupon.expiresAt && (
                    <span className="learning-prize-coupon-expired">
                      {t('settings.learning.couponExpired')}
                    </span>
                  )}
                </div>
                <p className="learning-prize-coupon-usage">
                  {t('settings.learning.couponUsageNote')}
                </p>
              </div>
            )}

            <p className="learning-prize-footnote">{t('settings.learning.prizeModalLine2')}</p>
            <button
              type="button"
              className="primary"
              onClick={() => setPrizeModalOpen(false)}
            >
              {t('settings.learning.prizeModalButton')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function FireworksCanvas({ activeKey }: { activeKey: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = 480;
    const height = 420;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.scale(dpr, dpr);

    interface Particle {
      x: number;
      y: number;
      vx: number;
      vy: number;
      alpha: number;
      decay: number;
      color: string;
      size: number;
      shape: 'spark' | 'confetti';
      rotation: number;
      vRot: number;
    }

    const palette = ['#f59e0b', '#10b981', '#38bdf8', '#f43f5e', '#a855f7', '#fde047'];
    const particles: Particle[] = [];

    function spawnBurst(cx: number, cy: number, count: number) {
      for (let i = 0; i < count; i += 1) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.32;
        const speed = 1.8 + Math.random() * 4.8;
        particles.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 1.1,
          alpha: 1,
          decay: 0.013 + Math.random() * 0.014,
          color: palette[Math.floor(Math.random() * palette.length)],
          size: 2.4 + Math.random() * 3.4,
          shape: i % 3 === 0 ? 'confetti' : 'spark',
          rotation: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 0.22,
        });
      }
    }

    spawnBurst(330, 260, 44);
    const t1 = setTimeout(() => spawnBurst(240, 195, 38), 240);
    const t2 = setTimeout(() => spawnBurst(375, 170, 40), 500);

    let frameId = 0;
    const render = () => {
      ctx.clearRect(0, 0, width, height);
      for (let i = particles.length - 1; i >= 0; i -= 1) {
        const p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.085;
        p.vx *= 0.985;
        p.rotation += p.vRot;
        p.alpha -= p.decay;
        if (p.alpha <= 0) {
          particles.splice(i, 1);
          continue;
        }
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.alpha);
        ctx.fillStyle = p.color;
        ctx.translate(p.x, p.y);
        if (p.shape === 'confetti') {
          ctx.rotate(p.rotation);
          ctx.fillRect(-p.size, -p.size * 0.55, p.size * 2, p.size * 1.1);
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.72, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      if (particles.length > 0) {
        frameId = requestAnimationFrame(render);
      }
    };
    frameId = requestAnimationFrame(render);

    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      cancelAnimationFrame(frameId);
    };
  }, [activeKey]);

  return <canvas ref={canvasRef} className="learning-fireworks-canvas" aria-hidden="true" />;
}

export function LearningCelebrationToast({
  onOpenChecklist,
}: {
  onOpenChecklist: (taskCode: string) => void;
}) {
  const { t } = useI18n();
  const celebrations = useLearningCelebrations();
  const latest = celebrations[celebrations.length - 1];

  useEffect(() => {
    if (!latest) return;
    const timer = setTimeout(() => dismissLearningCelebration(latest.id), 5600);
    return () => clearTimeout(timer);
  }, [latest?.id]);

  if (!latest) return null;
  const percent =
    latest.totalCount > 0 ? Math.round((latest.completedCount / latest.totalCount) * 100) : 100;

  return (
    <>
      <FireworksCanvas activeKey={latest.id} />
      <aside
        className="learning-celebration-layer"
        aria-live="polite"
        data-testid="learning-celebration-toast"
        data-completed-code={latest.task.code}
      >
        <div className="learning-celebration-card">
          <div className="learning-celebration-head">
            <span className="learning-celebration-badge">
              <PartyPopper size={16} aria-hidden="true" />
              {latest.allCompleted ? '全部挑战通关 · 神秘大奖已解锁！' : '挑战完成 · 为你喝彩！'}
            </span>
            <button
              type="button"
              className="learning-celebration-close"
              aria-label="关闭喝彩提示"
              onClick={() => dismissLearningCelebration(latest.id)}
            >
              <X size={14} />
            </button>
          </div>

          <div className="learning-celebration-task">
            <div className="learning-celebration-task-info">
              <span className="learning-celebration-order">{latest.task.globalOrder}</span>
              <strong title={latest.task.title}>{latest.task.title}</strong>
            </div>
            <span className="learning-status-tag done">
              <Check size={12} strokeWidth={2.5} aria-hidden="true" />
              已完成
            </span>
          </div>

          <div className="learning-step-track" aria-hidden="true">
            <div
              className="learning-step-fill"
              style={{ width: `${percent}%`, background: 'var(--success)' }}
            />
          </div>

          <div className="learning-celebration-footer">
            <span>
              {t('settings.learning.celebrationProgress', { done: latest.completedCount, total: latest.totalCount })}
            </span>
            <button
              type="button"
              className="learning-celebration-jump"
              onClick={() => {
                const code = latest.task.code;
                dismissLearningCelebration(latest.id);
                onOpenChecklist(code);
              }}
            >
              {t('settings.learning.viewChecklist')}
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}