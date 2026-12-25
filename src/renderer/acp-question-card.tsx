import { useRef, useState } from 'react';
import type { AcpQuestionForm } from '../shared/workbench';

export function AcpQuestionCard({
  sessionId,
  form,
  working,
  onAnswer,
}: {
  sessionId: string;
  form: AcpQuestionForm;
  working: boolean;
  onAnswer?: (answers?: Record<string, string>) => Promise<unknown>;
}) {
  const submitting = useRef(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  async function answer(answers?: Record<string, string>) {
    if (submitting.current) return;
    submitting.current = true;
    setSending(true);
    setError('');
    try {
      if (onAnswer) await onAnswer(answers);
      else await window.yispace.call('terminal.acp.answer', { id: sessionId, requestId: form.id, answers });
    } catch (reason) {
      submitting.current = false;
      setSending(false);
      setError(String(reason));
    }
  }
  const status = form.async ? (working ? 'Codex 仍在运行，可随时回答' : '可继续回答') : '等待你回答';
  const genericMessage = [
    'Codex needs your input to continue.',
    'Codex keeps working while you answer. Your answer continues the conversation.',
  ].includes(form.message);
  return (
    <form
      className="acp-question-card"
      aria-label="Codex 提问"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const answers = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
        void answer(answers);
      }}
    >
      <strong role="status">{status}</strong>
      {form.message && !genericMessage && <p>{form.message}</p>}
      {form.fields.map((field) => {
        const hasNote = form.fields.some((note) => note.noteFor === field.id);
        const required = field.required && !hasNote;
        return (
          <fieldset key={field.id} disabled={sending}>
            <legend>{field.title}</legend>
            {field.description && <small>{field.description}</small>}
            {field.options ? (
              field.options.map((option) => (
                <label className="acp-question-choice" key={option.value}>
                  <input type="radio" name={field.id} value={option.value} required={required} />
                  <span>
                    {option.label}
                    {option.description && <small>{option.description}</small>}
                  </span>
                </label>
              ))
            ) : field.secret ? (
              <input name={field.id} type="password" aria-label={field.title} required={required} />
            ) : (
              <textarea name={field.id} aria-label={field.title} rows={2} required={required} />
            )}
          </fieldset>
        );
      })}
      {error && (
        <p role="alert" className="workbench-error">
          {error}
        </p>
      )}
      <footer>
        <button type="submit" className="primary" disabled={sending}>
          提交回答
        </button>
        <button type="button" disabled={sending} onClick={() => void answer()}>
          跳过
        </button>
      </footer>
    </form>
  );
}
