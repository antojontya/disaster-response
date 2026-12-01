import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, Loader2, MessageSquare, Send, X } from 'lucide-react';
import type {
  AuthSession,
  BotChatMessage,
  DetectionTarget,
  WeatherTelemetry,
  WindyOverlay,
} from '../types/mission';

interface FloatingGeminiBotProps {
  selectedTarget: DetectionTarget;
  activeOverlay: WindyOverlay;
  weatherTelemetry: WeatherTelemetry;
  session: AuthSession | null;
}

const QUICK_PROMPTS = [
  'Summarize P1 rescue priorities right now',
  'Why is T-02 Thiru Vi Ka Bridge blocked?',
  'Which roles can export GeoJSON & approve dispatches?',
];

export default function FloatingGeminiBot({
  selectedTarget,
  activeOverlay,
  weatherTelemetry,
  session,
}: FloatingGeminiBotProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<BotChatMessage[]>([
    {
      id: 'welcome-1',
      sender: 'assistant',
      text: 'Gemini Ops Assistant ready. Ask about Chennai Adyar flood detections, safe UAV flight ceilings, accessible hospital corridors, or RBAC export protocols.',
      timestampUtc: '06:21:00 UTC',
    },
  ]);

  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || isSending) return;

    const userMsg: BotChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text: trimmed,
      timestampUtc: new Date().toISOString().slice(11, 19) + ' UTC',
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setIsSending(true);
    setError(null);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (session?.token) {
        headers.Authorization = `Bearer ${session.token}`;
      }

      const res = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: trimmed,
          history: nextHistory.slice(-6).map((m) => ({
            sender: m.sender,
            text: m.text,
          })),
          missionContext: {
            activeTargetCode: selectedTarget.code,
            activeTargetLabel: selectedTarget.label,
            activeOverlay,
            operatorRole: session?.role || 'Commander',
            rainfallRateMmHr: weatherTelemetry.rainfallRateMmHr,
            windGustKts: weatherTelemetry.windGustKts,
            adyarRiverStageMeters: weatherTelemetry.adyarRiverStageMeters,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gemini Ops Bot request failed.');
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          sender: 'assistant',
          text: data.reply,
          timestampUtc: data.timestampUtc || new Date().toISOString().slice(11, 19) + ' UTC',
        },
      ]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unable to reach Gemini Ops Assistant.');
    } finally {
      setIsSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    sendMessage(input);
  }

  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end">
      {/* Expanded Liquid Glass Chat Drawer */}
      {isOpen && (
        <section
          aria-label="Floating Gemini Command Assistant"
          className="mb-3 w-[340px] sm:w-[390px] max-w-[calc(100vw-2.5rem)] liquid-glass rounded-2xl overflow-hidden shadow-2xl flex flex-col"
        >
          {/* Drawer Header */}
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/80 dark:border-slate-700/70 bg-white/55 dark:bg-slate-900/65">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0">
                <Bot className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  Gemini Ops AI
                </h2>
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  Context: {selectedTarget.code} · {session?.role || 'Ops'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close Gemini Ops AI assistant"
              className="p-1.5 rounded-lg text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800/80 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Messages Stream */}
          <div className="p-3.5 space-y-3 max-h-[340px] overflow-y-auto">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.sender === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[88%] rounded-xl px-3 py-2 text-xs leading-relaxed ${
                    msg.sender === 'user'
                      ? 'bg-amber-500 text-slate-950 font-medium'
                      : 'liquid-glass-cell text-slate-800 dark:text-slate-200'
                  }`}
                >
                  {msg.text}
                </div>
                <span className="mt-1 text-[10px] font-mono text-slate-500 dark:text-slate-400 px-1">
                  {msg.sender === 'user' ? 'Operator' : 'Gemini Flash'} · {msg.timestampUtc}
                </span>
              </div>
            ))}

            {isSending && (
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 font-mono">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" aria-hidden="true" />
                Analyzing mission telemetry...
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="p-2.5 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/35 text-xs text-red-700 dark:text-red-200"
              >
                {error}
              </div>
            )}
            <div ref={scrollEndRef} />
          </div>

          {/* Quick Prompts */}
          <div className="px-3.5 pb-2 flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={isSending}
                onClick={() => sendMessage(prompt)}
                className="text-[11px] text-left px-2 py-1 rounded-md border border-slate-300/80 dark:border-slate-700/80 bg-white/60 dark:bg-slate-900/60 text-slate-700 dark:text-slate-300 hover:border-amber-500/60 transition-colors cursor-pointer"
              >
                {prompt}
              </button>
            ))}
          </div>

          {/* Input Bar */}
          <form
            onSubmit={handleSubmit}
            className="p-3 border-t border-slate-200/80 dark:border-slate-700/70 bg-white/45 dark:bg-slate-900/50 flex items-center gap-2"
          >
            <label htmlFor="floating-gemini-input" className="sr-only">
              Ask Gemini Ops AI
            </label>
            <input
              id="floating-gemini-input"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about routes, targets, weather..."
              maxLength={600}
              className="flex-1 min-w-0 px-3 py-2 text-xs bg-white/90 dark:bg-[#0B0F17]/85 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              aria-label="Send message to Gemini Ops AI"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 transition-colors shrink-0 cursor-pointer"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      )}

      {/* Floating Liquid Glass Launcher Button */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-label={isOpen ? 'Minimize Gemini Ops AI bot' : 'Open Gemini Ops AI bot'}
        className="liquid-glass inline-flex items-center gap-2.5 px-4 py-2.5 rounded-full text-xs font-semibold text-slate-900 dark:text-slate-100 hover:scale-[1.02] active:scale-[0.98] transition-transform shadow-xl cursor-pointer"
      >
        <span className="w-6 h-6 rounded-full bg-amber-500 text-slate-950 flex items-center justify-center shrink-0">
          {isOpen ? (
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          ) : (
            <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
          )}
        </span>
        <span className="whitespace-nowrap">Gemini Ops AI</span>
      </button>
    </div>
  );
}
