import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

interface PromptOptions {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** Without an input it is a confirmation dialog. */
  input?: boolean;
}

type Pending = PromptOptions & { resolve: (value: string | null) => void };

interface DialogApi {
  prompt: (opts: Omit<PromptOptions, 'input'>) => Promise<string | null>;
  confirm: (opts: Omit<PromptOptions, 'input' | 'defaultValue' | 'placeholder'>) => Promise<boolean>;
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

  const close = (value: string | null) => {
    pending?.resolve(value);
    setPending(null);
  };

  return (
    <Ctx.Provider value={{ prompt, confirm }}>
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
    // Select the file name without its extension, like most file managers.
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
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
      )}
      <div className="dialog-actions">
        <button className="btn" onClick={() => onClose(null)}>Cancel</button>
        <button className={`btn ${pending.danger ? 'btn-danger' : 'btn-primary'}`} onClick={submit} autoFocus={!pending.input}>
          {pending.confirmLabel ?? 'OK'}
        </button>
      </div>
    </Modal>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-header">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
