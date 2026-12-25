import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

interface PromptOptions {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** Without an input it is a confirmation or alert dialog. */
  input?: boolean;
  /** Single-button notice (hides Cancel). */
  alertOnly?: boolean;
}

type Pending = PromptOptions & { resolve: (value: string | null) => void };

interface DialogApi {
  prompt: (opts: Omit<PromptOptions, 'input' | 'alertOnly'>) => Promise<string | null>;
  confirm: (opts: Omit<PromptOptions, 'input' | 'defaultValue' | 'placeholder' | 'alertOnly'>) => Promise<boolean>;
  alert: (opts: Pick<PromptOptions, 'title' | 'message' | 'confirmLabel'>) => Promise<void>;
}

const Ctx = createContext<DialogApi | null>(null);

export function useDialog(): DialogApi {
  const api = useContext(Ctx);
  if (!api) throw new Error('useDialog must be used inside <DialogProvider>');
  return api;
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);

  const prompt = useCallback<DialogApi['prompt']>(
    (opts) => new Promise((resolve) => setPending({ ...opts, input: true, resolve })),
    [],
  );
  const confirm = useCallback<DialogApi['confirm']>(
    (opts) => new Promise((resolve) => setPending({ ...opts, input: false, resolve: (v) => resolve(v !== null) })),
    [],
  );
  const alert = useCallback<DialogApi['alert']>(
    (opts) => new Promise((resolve) => setPending({ ...opts, input: false, alertOnly: true, resolve: () => resolve() })),
    [],
  );

  const close = (value: string | null) => {
    pending?.resolve(value);
    setPending(null);
  };

  return (
    <Ctx.Provider value={{ prompt, confirm, alert }}>
      {children}
      {pending && <DialogView key={pending.title} pending={pending} onClose={close} />}
    </Ctx.Provider>
  );
}

function DialogView({ pending, onClose }: { pending: Pending; onClose: (v: string | null) => void }) {
  const [value, setValue] = useState(pending.defaultValue ?? '');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    const dot = el.value.lastIndexOf('.');
    const slash = el.value.lastIndexOf('/');
    el.setSelectionRange(slash + 1, dot > slash + 1 ? dot : el.value.length);
  }, []);

  const submit = () => {
    if (pending.input && !value.trim()) return;
    onClose(pending.input ? value.trim() : '');
  };

  return (
    <Modal title={pending.title} onClose={() => onClose(null)}>
      {pending.message && <p className="dialog-message">{pending.message}</p>}
      {pending.input && (
        <input
          ref={input}
          className="text-input"
          value={value}
          placeholder={pending.placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            // Closing hands focus back to the opener button; without this the same Enter "clicks" it and reopens the dialog.
            e.preventDefault();
            submit();
          }}
        />
      )}
      <div className="dialog-actions">
        {!pending.alertOnly && <button className="btn" onClick={() => onClose(null)}>Cancel</button>}
        <button className={`btn ${pending.danger ? 'btn-danger' : 'btn-primary'}`} onClick={submit} autoFocus={!pending.input}>
          {pending.confirmLabel ?? 'OK'}
        </button>
      </div>
    </Modal>
  );
}

/** Open modals, innermost last: only the top one reacts to Escape and Tab. */
const modalStack: object[] = [];

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea, [tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  useEffect(() => {
    const el = box.current!;
    const token = {};
    modalStack.push(token);
    if (!el.contains(document.activeElement)) {
      (el.querySelector<HTMLElement>(`.modal-body :is(${FOCUSABLE})`) ?? el.querySelector<HTMLElement>(FOCUSABLE))?.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== token) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      } else if (e.key === 'Tab') {
        const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      modalStack.splice(modalStack.indexOf(token), 1);
      if (opener?.isConnected) opener.focus();
    };
  }, [opener]);

  const titleId = `modal-title-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
