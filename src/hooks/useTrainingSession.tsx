import { useState, useCallback, useRef, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "./useAuth";
import { Scenario } from "@/lib/scenarios";
import { analyzeChecklistFromConversation } from "@/lib/checklist";
import { analyzePhoneChecklistFromConversation } from "@/lib/phoneChecklist";
import { analyzePhoneModule1Checklist, phoneModule1Checklist } from "@/lib/phoneModule1Checklist";
import { analyzeCricChecklistFromConversation } from "@/lib/cricChecklist";
import { analyzeTradeChecklistFromConversation } from "@/lib/tradeChecklist";
import { calculateEffectiveProgress, getEffectiveChecklist } from "@/lib/effectiveChecklist";
import { toast } from "sonner";
import { logger } from "@/lib/logger";
import { AIRequestError, aiResponseError, aiInvokeError } from "@/lib/aiErrors";
import { canScoreSession, countSalespersonTurns, turnsRemaining, TOO_SHORT_MESSAGE } from "@/lib/sessionRules";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
}

interface SessionState {
  id: string | null;
  scenario: Scenario | null;
  messages: Message[];
  checklistState: Record<string, boolean>;
  isActive: boolean;
  startTime: Date | null;
  elapsedSeconds: number;
}

export function useTrainingSession() {
  const { user, profile } = useAuth();
  
  const [sessionState, setSessionState] = useState<SessionState>({
    id: null,
    scenario: null,
    messages: [],
    checklistState: {},
    isActive: false,
    startTime: null,
    elapsedSeconds: 0,
  });
  const [isLoading] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [isGrading, setIsGrading] = useState(false);
  const [scoringError, setScoringError] = useState<string | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  // The saved session row is created lazily on the rep's first message.
  // One shared promise per attempt guarantees a single row even if two
  // messages are sent before the insert returns.
  const rowRef = useRef<Promise<string> | null>(null);
  const attemptRef = useRef(0);

  // Timer logic
  useEffect(() => {
    if (sessionState.isActive && sessionState.startTime) {
      timerRef.current = setInterval(() => {
        setSessionState((prev) => ({
          ...prev,
          elapsedSeconds: Math.floor(
            (Date.now() - prev.startTime!.getTime()) / 1000
          ),
        }));
      }, 1000);
    }

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, [sessionState.isActive, sessionState.startTime]);

  const ensureSessionRow = useCallback(
    (scenario: Scenario): Promise<string> => {
      if (rowRef.current) return rowRef.current;
      if (!user) return Promise.reject(new Error("Not signed in"));
      const attempt = attemptRef.current;
      const created = (async () => {
        const { data, error } = await supabase
          .from("training_sessions")
          .insert({
            user_id: user.id,
            dealership_id: profile?.dealership_id || null,
            scenario_type: scenario.id,
            status: "in_progress",
            conversation: [],
            checklist_state: {},
          })
          .select()
          .single();
        if (error) throw error;
        if (attemptRef.current === attempt) {
          setSessionState((prev) => ({ ...prev, id: data.id }));
        } else {
          // The rep restarted before the save finished: close the stray row.
          supabase.from("training_sessions").update({ status: "abandoned" }).eq("id", data.id)
            .then(() => {}, (err) => logger.error("Failed to close unused session:", err));
        }
        return data.id as string;
      })();
      rowRef.current = created;
      // A failed save is retried on the next message instead of being remembered.
      created.catch(() => { if (rowRef.current === created) rowRef.current = null; });
      return created;
    },
    [user, profile]
  );

  /** Close the saved row for this attempt if it is too short to ever be scored. */
  const discardIfTooShort = useCallback(() => {
    const row = rowRef.current;
    if (!row || canScoreSession(sessionState.messages)) return;
    row.then(
      (id) => supabase.from("training_sessions").update({ status: "abandoned" }).eq("id", id)
        .then(() => {}, (err) => logger.error("Failed to close short session:", err)),
      () => {},
    );
  }, [sessionState.messages]);

  // Opens (or restarts) a role-play locally. Nothing is saved until the rep
  // sends a first message; a customer opening line stays on screen only.
  const startSession = useCallback(
    (scenario: Scenario) => {
      discardIfTooShort();
      attemptRef.current += 1;
      rowRef.current = null;
      setScoringError(null);
      setIsTyping(false);
      setStreamingText("");

      const initialMessages: Message[] = [];
      if (scenario.customerOpens && scenario.openingLine) {
        initialMessages.push({
          id: crypto.randomUUID(),
          role: "assistant",
          content: scenario.openingLine,
          timestamp: new Date(),
        });
      }

      setSessionState({
        id: null,
        scenario,
        messages: initialMessages,
        checklistState: {},
        isActive: true,
        startTime: new Date(),
        elapsedSeconds: 0,
      });
    },
    [discardIfTooShort]
  );

  const sendMessage = useCallback(
    async (content: string, options?: { onError?: (content: string) => void }) => {
      if (!sessionState.isActive || !sessionState.scenario || !content.trim()) return;
      const attempt = attemptRef.current;
      // Start saving the session now, but never make the customer's reply wait for it.
      const rowId = ensureSessionRow(sessionState.scenario);
      rowId.catch((err) => logger.error("Failed to save training session:", err));

      const userMessage: Message = {
        id: crypto.randomUUID(),
        role: "user",
        content: content.trim(),
        timestamp: new Date(),
      };

      const updatedMessages = [...sessionState.messages, userMessage];
      setSessionState((prev) => ({
        ...prev,
        messages: updatedMessages,
      }));
      setIsTyping(true);

      try {
        const payload = {
          messages: updatedMessages.map((m) => ({ role: m.role, content: m.content })),
          scenarioId: sessionState.scenario.id,
          difficulty: sessionState.scenario.difficulty,
          stream: true,
        };

        // Stream the reply word-by-word; retry automatically if nothing arrived yet.
        const streamOnce = async (): Promise<string> => {
          const { data: { session } } = await supabase.auth.getSession();
          const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/training-chat`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
              Authorization: `Bearer ${session?.access_token ?? ""}`,
            },
            body: JSON.stringify(payload),
          });
          if (!res.ok) throw await aiResponseError(res, "The customer didn't respond. Your message is back in the box — tap send to try again.");
          if (!res.body) throw new Error(`training-chat ${res.status}`);
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let text = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let idx: number;
            while ((idx = buffer.indexOf("\n")) !== -1) {
              const line = buffer.slice(0, idx).replace(/\r$/, "");
              buffer = buffer.slice(idx + 1);
              if (!line.startsWith("data:")) continue;
              const json = line.slice(5).trim();
              if (!json || json === "[DONE]") continue;
              try {
                const parsed = JSON.parse(json) as { choices?: { delta?: { content?: string } }[] };
                const delta = parsed.choices?.[0]?.delta?.content;
                if (delta) {
                  text += delta;
                  setStreamingText(text);
                }
              } catch {
                buffer = line + "\n" + buffer;
                break;
              }
            }
          }
          if (!text.trim()) throw new Error("Empty reply");
          return text.trim();
        };

        let aiContent: string;
        try {
          aiContent = await streamOnce();
        } catch (firstErr) {
          // Never retry credit exhaustion, denials, or other terminal HTTP errors.
          if (firstErr instanceof AIRequestError && firstErr.status < 500) throw firstErr;
          logger.warn("Reply failed, retrying once:", firstErr);
          setStreamingText("");
          await new Promise((r) => setTimeout(r, 800));
          aiContent = await streamOnce();
        }
        if (attemptRef.current !== attempt) return; // restarted while the customer was replying
        setStreamingText("");
        const aiMessage: Message = {
          id: crypto.randomUUID(),
          role: "assistant",
          content: aiContent,
          timestamp: new Date(),
        };

        const allMessages = [...updatedMessages, aiMessage];

        // Analyze checklist based on scenario category
        const isObjectionHandling = sessionState.scenario?.category === "objection-handling";
        const isPhone = sessionState.scenario?.category === "inbound-call";
        const isTrade =
          !isObjectionHandling &&
          !isPhone &&
          !!sessionState.scenario?.customerName &&
          !!sessionState.scenario?.tradeVehicle;
        const convo = allMessages.map((m) => ({ role: m.role, content: m.content }));
        const newChecklistState = isObjectionHandling
          ? analyzeCricChecklistFromConversation(convo, sessionState.checklistState)
          : isPhone
            ? analyzePhoneModule1Checklist(convo, sessionState.checklistState)
            : isTrade
              ? analyzeTradeChecklistFromConversation(
                  convo,
                  analyzeChecklistFromConversation(convo, sessionState.checklistState),
                  "trade",
                )
              : analyzeChecklistFromConversation(convo, sessionState.checklistState);

        setSessionState((prev) => ({
          ...prev,
          messages: allMessages,
          checklistState: newChecklistState,
        }));

        // Save to database in background (non-blocking)
        const conversationForDb = allMessages.map((m) => ({
          ...m,
          timestamp: m.timestamp.toISOString(),
        }));
        
        rowId
          .catch(() => ensureSessionRow(sessionState.scenario!))
          .then((id) =>
            supabase
              .from("training_sessions")
              .update({
                conversation: conversationForDb,
                checklist_state: newChecklistState,
              })
              .eq("id", id)
          )
          .then(
            () => {},
            (err) => logger.error("Failed to save conversation:", err)
          );
      } catch (error) {
        if (attemptRef.current !== attempt) return;
        logger.error("Error sending message:", error);
        setStreamingText("");
        toast.error(error instanceof AIRequestError ? error.message : "The customer didn't respond. Your message is back in the box — tap send to try again.");
        options?.onError?.(content);
      } finally {
        if (attemptRef.current === attempt) setIsTyping(false);
      }
    },
    [sessionState, ensureSessionRow]
  );

  const endSession = useCallback(async () => {
    if (!sessionState.scenario) return null;
    // Same rule the server enforces: too short means no score.
    if (!canScoreSession(sessionState.messages)) {
      toast.error(TOO_SHORT_MESSAGE);
      return null;
    }

    if (timerRef.current) {
      clearInterval(timerRef.current);
    }

    setIsGrading(true);
    setScoringError(null);
    try {
      const sessionId = await ensureSessionRow(sessionState.scenario);
      // Calculate scores based on scenario type
      const checklistProgress = sessionState.scenario
        ? calculateEffectiveProgress(sessionState.scenario, sessionState.checklistState)
        : 0;
      
      // Get AI evaluation
      const effectiveItems = sessionState.scenario
        ? getEffectiveChecklist(sessionState.scenario).map((i) => i.id)
        : [];
      const evalResponse = await supabase.functions.invoke("evaluate-session", {
        body: {
          sessionId,
          messages: sessionState.messages,
          scenario: sessionState.scenario,
          checklistState: sessionState.checklistState,
          effectiveChecklistIds: effectiveItems,
          durationSeconds: sessionState.elapsedSeconds,
        },
      });

      if (evalResponse.error) throw await aiInvokeError(evalResponse.error, "Failed to save session results");
      const evaluation = evalResponse.data;
      if (!evaluation) throw new Error("No saved evaluation returned");

      setSessionState((prev) => ({
        ...prev,
        isActive: false,
      }));

      return {
        sessionId,
        ...evaluation,
        categories: evaluation.categories || null,
        overallTip: evaluation.overallTip || null,
        personalityType: evaluation.personalityType || null,
        moments: evaluation.moments || [],
        conversation: sessionState.messages,
        checklistState: sessionState.checklistState,
        durationSeconds: sessionState.elapsedSeconds,
        scenarioType: sessionState.scenario?.id,
      };
    } catch (error) {
      logger.error("Error ending session:", error);
      const message = error instanceof AIRequestError ? error.message : "Scoring failed. Your conversation is saved; please retry.";
      setScoringError(message);
      toast.error(message);
      return null;
    } finally {
      setIsGrading(false);
    }
  }, [sessionState, ensureSessionRow]);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  return {
    sessionState,
    isLoading,
    isTyping,
    streamingText,
    isGrading,
    scoringError,
    startSession,
    sendMessage,
    endSession,
    discardIfTooShort,
    salespersonTurns: countSalespersonTurns(sessionState.messages),
    turnsToScore: turnsRemaining(sessionState.messages),
    formatTime,
  };
}
