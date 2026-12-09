import { useState, useEffect, useMemo } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Play, AlertCircle, RotateCcw } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { AuthGuard } from "@/components/auth/AuthGuard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import VideoPlayer from "@/components/learn/VideoPlayer";
import { PracticeScenario, PracticeScenarioData } from "@/components/learn/PracticeScenario";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { prefetchTrainingVideoUrls } from "@/lib/trainingVideoUrl";
import { completeModule } from "@/lib/moduleCompletion";

interface Section {
  id: string;
  title: string;
  content_type: string;
  content_html: string | null;
  video_url: string | null;
  sort_order: number;
}

interface QuizQuestion {
  id: string;
  question: string;
  options: { text: string; correct?: boolean }[];
  explanation: string | null;
  sort_order: number;
}

interface DBPracticeScenario {
  id: string;
  difficulty: string;
  title: string;
  customer_setup: string;
  customer_quote: string;
  decision_points: any[];
  is_active: boolean;
}

interface ModuleData {
  id: string;
  title: string;
  description: string | null;
  video_url: string | null;
  video_title: string | null;
  sections: Section[];
  quiz_questions: QuizQuestion[];
  practice_scenarios: DBPracticeScenario[];
}

const QUIZ_PASS_THRESHOLD = 80;

type ModuleStage = { type: "intro" | "section" | "practice" | "quiz"; title: string; index?: number };

const getWatchedStorageKey = (moduleId: string) => `module-watched-videos:${moduleId}`;

const readWatchedVideos = (moduleId: string) => {
  if (typeof window === "undefined") return new Set<string>();
  try {
    const raw = window.localStorage.getItem(getWatchedStorageKey(moduleId));
    return raw ? new Set(JSON.parse(raw) as string[]) : new Set<string>();
  } catch {
    return new Set<string>();
  }
};

// Short stamp of a video URL. Progress is tied to the exact video a learner
// watched, so when a course video is added or replaced the old "watched"
// record no longer counts and the new video plays before they move on.
const videoStamp = (url?: string | null) => {
  if (!url) return "";
  let h = 5381;
  for (let i = 0; i < url.length; i++) h = ((h << 5) + h + url.charCodeAt(i)) >>> 0;
  return `#${h.toString(36)}`;
};

const getStageProgressKey = (stage?: ModuleStage, module?: ModuleData | null) => {
  if (!stage) return null;
  if (stage.type === "intro") return `intro${videoStamp(module?.video_url)}`;
  if (stage.type === "section" && stage.index !== undefined)
    return `section-${stage.index}${videoStamp(module?.sections[stage.index]?.video_url)}`;
  if (stage.type === "practice" && stage.index !== undefined) return `practice-${stage.index}`;
  return null;
};

export default function DealershipModuleContent() {
  const { moduleId } = useParams<{ moduleId: string }>();
  const navigate = useNavigate();
  const { user, profile } = useAuth();
  const [module, setModule] = useState<ModuleData | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentStage, setCurrentStage] = useState(0); // 0 = intro/video, 1..n = sections, last = quiz
  const [resumeApplied, setResumeApplied] = useState(false);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, number>>({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  const [roleplays, setRoleplays] = useState<{ id: string; name: string; difficulty: string }[]>([]);
  const watchedStorageKey = getWatchedStorageKey(moduleId || "");
  const [watchedVideos, setWatchedVideos] = useState<Set<string>>(() => readWatchedVideos(moduleId || ""));

  const persistWatched = (next: Set<string>) => {
    try {
      window.localStorage.setItem(watchedStorageKey, JSON.stringify([...next]));
    } catch {
      /* ignore */
    }
  };

  const markStageComplete = async (key: string) => {
    setWatchedVideos((prev) => {
      const next = new Set(prev);
      next.add(key);
      persistWatched(next);
      return next;
    });
    // Persist to DB so progress survives across devices
    if (user && moduleId) {
      const { error } = await supabase
        .from("module_section_progress")
        .upsert(
          {
            user_id: user.id,
            module_id: moduleId,
            section_key: key,
            watched_at: new Date().toISOString(),
          },
          { onConflict: "user_id,module_id,section_key" }
        );
      if (error) throw error;
    }
  };

  const markVideoWatched = (key: string) => {
    markStageComplete(key).catch((error) => {
      console.warn("Failed to save section progress", error);
    });
  };



  const dbId = moduleId || "";

  useEffect(() => {
    async function load() {
      setLoading(true);
      setResumeApplied(false);
      setCurrentStage(0);
      setQuizAnswers({});
      setQuizSubmitted(false);
      const localWatched = readWatchedVideos(dbId);
      setWatchedVideos(localWatched);
      const { data: mod, error } = await supabase
        .from("dealership_modules")
        .select("*")
        .eq("id", dbId)
        .single();

      if (error || !mod) {
        toast.error("Module not found");
        navigate("/learn");
        return;
      }

      const [secRes, quizRes, practiceRes, progressRes] = await Promise.all([
        supabase
          .from("dealership_module_sections")
          .select("*")
          .eq("module_id", dbId)
          .order("sort_order"),
        supabase
          .from("dealership_quiz_questions")
          .select("*")
          .eq("module_id", dbId)
          .order("sort_order"),
        supabase
          .from("dealership_practice_scenarios")
          .select("*")
          .eq("module_id", dbId)
          .eq("is_active", true)
          .order("sort_order"),
        user
          ? supabase
              .from("module_section_progress")
              .select("section_key")
              .eq("user_id", user.id)
              .eq("module_id", dbId)
          : Promise.resolve({ data: [] as { section_key: string }[] }),
      ]);

      // DB is the source of truth. If it has no progress for this module but the
      // local cache does, the cache is stale (e.g. progress was reset) — discard it.
      const dbKeys = (progressRes.data || []).map((r) => r.section_key);
      const mergedWatched =
        user && dbKeys.length === 0 && localWatched.size > 0
          ? new Set<string>()
          : new Set([...localWatched, ...dbKeys]);
      setWatchedVideos(mergedWatched);
      persistWatched(mergedWatched);

      setModule({
        ...mod,
        sections: secRes.data || [],
        quiz_questions: (quizRes.data || []).map((q: { id: string; question: string; options: unknown; explanation: string | null; sort_order: number }) => ({
          ...q,
          options: typeof q.options === "string" ? JSON.parse(q.options) : q.options,
        })),
        practice_scenarios: (practiceRes.data || []) as unknown as DBPracticeScenario[],
      });
      const { data: rpData } = await supabase
        .from("custom_scenarios")
        .select("id, name, difficulty")
        .eq("module_id", dbId)
        .eq("is_active", true)
        .order("created_at");
      const order: Record<string, number> = { beginner: 0, intermediate: 1, advanced: 2 };
      setRoleplays(
        (rpData || []).slice().sort((a, b) => (order[a.difficulty] ?? 9) - (order[b.difficulty] ?? 9))
      );
      setLoading(false);
    }
    load();
  }, [dbId, user]);

  const queryClient = useQueryClient();
  useEffect(() => {
    if (!module) return;
    prefetchTrainingVideoUrls(queryClient, [module.video_url, ...module.sections.map((s) => s.video_url)]);
  }, [module, queryClient]);


  const hasVideo = !!module?.video_url;
  const sections = module?.sections || [];
  const hasQuiz = (module?.quiz_questions.length || 0) > 0;
  const practiceScenarios = module?.practice_scenarios || [];
  const hasPractice = practiceScenarios.length > 0;

  // Stages: [intro/video, ...sections, ...practice, quiz?]
  const stages = useMemo<ModuleStage[]>(() => {
    if (!module) return [];
    const nextStages: ModuleStage[] = [];
    if (module.video_url || module.description) {
      nextStages.push({ type: "intro", title: module.video_title || "Introduction" });
    }
    module.sections.forEach((s, i) => nextStages.push({ type: "section", title: s.title, index: i }));
    module.practice_scenarios.forEach((ps, i) =>
      nextStages.push({ type: "practice", title: `Practice: ${ps.title}`, index: i })
    );
    if (module.quiz_questions.length > 0) nextStages.push({ type: "quiz", title: "Knowledge Check" });
    return nextStages;
  }, [module]);

  const totalStages = stages.length;

  // Auto-resume to the first incomplete stage (once per module load)
  useEffect(() => {
    if (loading || !module || resumeApplied || totalStages === 0) return;

    const firstIncompleteIndex = stages.findIndex((stage) => {
      const key = getStageProgressKey(stage, module);
      return key ? !watchedVideos.has(key) : true;
    });
    const resumeIndex = firstIncompleteIndex === -1 ? totalStages - 1 : firstIncompleteIndex;

    setResumeApplied(true);
    if (resumeIndex !== currentStage) {
      setCurrentStage(resumeIndex);
    }
  }, [currentStage, loading, module, resumeApplied, stages, totalStages, watchedVideos]);


  if (loading) {
    return (
      <AuthGuard>
        <AppLayout>
          <div className="flex items-center justify-center min-h-[60vh]">
            <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
          </div>
        </AppLayout>
      </AuthGuard>
    );
  }

  if (!module) return null;

  const current = stages[currentStage] || stages[0];

  const handleComplete = async (destination = "/learn") => {
    if (!user) return;
    const moduleKey = `dealership-${dbId}`;
    const score = hasQuiz ? calculateScore() : null;
    try {
      await completeModule(moduleKey, quizAnswers);
      toast.success("Module completed!");
      navigate(destination);
    } catch (err) {
      const { captureError } = await import("@/lib/errorCapture");
      await captureError(err, {
        where: "DealershipModuleContent.handleComplete",
        moduleKey,
        dbId,
        quizScore: score,
        stage: currentStage,
        totalStages,
      });
      toast.error("Failed to save completion. The error has been logged.");
    }
  };

  const calculateScore = () => {
    if (!module.quiz_questions.length) return 0;
    let correct = 0;
    module.quiz_questions.forEach((q) => {
      const selected = quizAnswers[q.id];
      if (selected !== undefined && q.options[selected]?.correct) correct++;
    });
    return Math.round((correct / module.quiz_questions.length) * 100);
  };

  const handleNext = async () => {
    const progressKey = getStageProgressKey(current, module);
    if (progressKey) {
      try {
        await markStageComplete(progressKey);
      } catch (error) {
        console.warn("Failed to save section progress", error);
      }
    }

    if (currentStage < totalStages - 1) {
      setCurrentStage((s) => s + 1);
      window.scrollTo(0, 0);
    } else {
      handleComplete(roleplays[0] ? `/training/custom-${roleplays[0].id}` : "/learn");
    }
  };

  const handleBack = () => {
    if (currentStage > 0) setCurrentStage((s) => s - 1);
    else navigate("/learn");
  };

  return (
    <AuthGuard>
      <AppLayout>
        <div className="p-4 sm:p-8 max-w-6xl mx-auto">
          {/* Progress bar */}
          <div className="mb-6">
            <div className="flex items-center justify-between mb-2">
              <button onClick={handleBack} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors">
                <ArrowLeft className="w-4 h-4" />
                Back
              </button>
              <span className="text-sm text-muted-foreground">
                {currentStage + 1} / {totalStages}
              </span>
            </div>
            <div className="w-full bg-muted rounded-full h-1.5">
              <div
                className="bg-primary h-1.5 rounded-full transition-all duration-300"
                style={{ width: `${((currentStage + 1) / totalStages) * 100}%` }}
              />
            </div>
          </div>

          <h1 className="text-2xl font-bold text-foreground mb-1">{module.title}</h1>
          <p className="text-sm text-muted-foreground mb-6">{current.title}</p>

          {/* Intro / Video stage */}
          {current.type === "intro" && (
            <div className="space-y-6">
              {module.description && (
                <div className="card-premium p-6">
                  <p className="text-muted-foreground">{module.description}</p>
                </div>
              )}
              {hasVideo && (
                <VideoPlayer
                  videoUrl={module.video_url!}
                  title={module.video_title || module.title}
                  onComplete={() => markVideoWatched(`intro${videoStamp(module.video_url)}`)}
                />
              )}
              {hasVideo && !watchedVideos.has(`intro${videoStamp(module.video_url)}`) && (
                <p className="text-xs text-muted-foreground text-center">
                  Watch the video to continue.
                </p>
              )}
            </div>
          )}

          {/* Section content */}
          {current.type === "section" && current.index !== undefined && (
            <div className="space-y-6">
              {sections[current.index].video_url && (
                <VideoPlayer
                  videoUrl={sections[current.index].video_url!}
                  title={sections[current.index].title}
                  onComplete={() =>
                    markVideoWatched(
                      `section-${current.index}${videoStamp(sections[current.index].video_url)}`
                    )
                  }
                />
              )}
              {sections[current.index].video_url &&
                !watchedVideos.has(
                  `section-${current.index}${videoStamp(sections[current.index].video_url)}`
                ) && (
                  <p className="text-xs text-muted-foreground text-center">
                    Watch the video to continue.
                  </p>
                )}
              {sections[current.index].content_html && (
                <div
                  className="lesson-content card-premium p-6 sm:p-10 prose prose-base lg:prose-lg dark:prose-invert max-w-none"
                  dangerouslySetInnerHTML={{ __html: sections[current.index].content_html! }}
                />
              )}
              {!sections[current.index].content_html && !sections[current.index].video_url && (
                <div className="card-premium p-6 text-center text-muted-foreground">
                  Content coming soon for this section.
                </div>
              )}
            </div>
          )}

          {/* Practice scenario stage */}
          {current.type === "practice" && current.index !== undefined && (() => {
            const ps = practiceScenarios[current.index];
            const hasDecisionPoints = Array.isArray(ps.decision_points) && ps.decision_points.length > 0;

            if (!hasDecisionPoints) {
              return (
                <div className="space-y-4">
                  <Badge variant="outline" className="capitalize">{ps.difficulty}</Badge>
                  <div className="card-premium p-6 space-y-4">
                    <h3 className="text-lg font-semibold text-foreground">{ps.title}</h3>
                    <p className="text-sm text-muted-foreground">{ps.customer_setup}</p>
                    {ps.customer_quote && (
                      <div className="p-3 md:p-4 rounded-lg bg-muted/50 border border-border italic text-sm md:text-base text-foreground">
                        "{ps.customer_quote}"
                      </div>
                    )}
                    <Button
                      onClick={() => {
                        const key = getStageProgressKey(current, module);
                        if (key) markStageComplete(key).catch(() => {});
                        const quizIndex = stages.findIndex((s) => s.type === "quiz");
                        if (quizIndex !== -1) {
                          setCurrentStage(quizIndex);
                          window.scrollTo(0, 0);
                        } else {
                          handleComplete();
                        }
                      }}
                      className="w-full sm:w-auto gap-2"
                    >
                      <Play className="w-4 h-4" />
                      {hasQuiz ? "Continue to Knowledge Check" : "Complete Module"}
                    </Button>
                  </div>
                </div>
              );
            }

            const scenarioData: PracticeScenarioData = {
              id: ps.id,
              title: ps.title,
              customerSetup: ps.customer_setup,
              customerQuote: ps.customer_quote,
              decisionPoints: (ps.decision_points || []).map((dp: any) => ({
                id: dp.id,
                prompt: dp.prompt,
                context: dp.context,
                options: (dp.options || []).map((o: any) => ({
                  id: o.id,
                  text: o.text,
                  quality: o.quality,
                  feedback: o.feedback,
                  points: o.points,
                })),
              })),
            };
            return (
              <div className="space-y-4">
                <Badge variant="outline" className="capitalize">{ps.difficulty}</Badge>
                <PracticeScenario scenario={scenarioData} />
              </div>
            );
          })()}

          {/* Quiz stage */}
          {current.type === "quiz" && (
            <div className="space-y-6">
              {module.quiz_questions.map((q, qi) => (
                <div key={q.id} className="card-premium p-6">
                  <p className="font-medium text-foreground mb-4">
                    {qi + 1}. {q.question}
                  </p>
                  <div className="space-y-2">
                    {q.options.map((opt: any, oi: number) => {
                      const selected = quizAnswers[q.id] === oi;
                      const showResult = quizSubmitted;
                      const isCorrect = opt.correct;
                      return (
                        <button
                          key={oi}
                          onClick={() => {
                            if (quizSubmitted) return;
                            setQuizAnswers((prev) => ({ ...prev, [q.id]: oi }));
                          }}
                          className={`w-full text-left p-3 rounded-lg border transition-colors ${
                            showResult && selected && isCorrect
                              ? "border-success bg-success/10"
                              : showResult && selected && !isCorrect
                              ? "border-destructive bg-destructive/10"
                              : showResult && isCorrect
                              ? "border-success/50 bg-success/5"
                              : selected
                              ? "border-primary bg-primary/10"
                              : "border-border hover:border-primary/50"
                          }`}
                        >
                          <span className="text-sm">{opt.text}</span>
                        </button>
                      );
                    })}
                  </div>
                  {quizSubmitted && q.explanation && (
                    <p className="mt-3 text-sm text-muted-foreground italic">{q.explanation}</p>
                  )}
                </div>
              ))}
              {!quizSubmitted && (
                <Button
                  onClick={() => setQuizSubmitted(true)}
                  disabled={Object.keys(quizAnswers).length < module.quiz_questions.length}
                  className="w-full"
                >
                  Submit Answers
                </Button>
              )}
              {quizSubmitted && (() => {
                const score = calculateScore();
                const passed = score >= QUIZ_PASS_THRESHOLD;
                return (
                  <div className="card-premium p-6 text-center space-y-3">
                    {passed ? (
                      <>
                        <CheckCircle2 className="w-10 h-10 text-success mx-auto" />
                        <p className="text-lg font-semibold text-foreground">
                          Passed — Score: {score}%
                        </p>
                        {roleplays.length > 0 && (
                          <div className="pt-4 mt-2 border-t border-border text-left space-y-3">
                            <p className="text-sm font-semibold text-foreground text-center">
                              Now put it into practice
                            </p>
                            {roleplays.map((rp) => (
                              <button
                                key={rp.id}
                                onClick={() => handleComplete(`/training/custom-${rp.id}`)}
                                className="w-full min-h-[48px] flex items-center gap-3 p-3 rounded-lg border border-border bg-muted/40 hover:bg-muted transition-colors text-left"
                              >
                                <Play className="w-5 h-5 text-primary shrink-0" />
                                <span className="flex-1 text-sm font-medium text-foreground">{rp.name}</span>
                                <Badge variant="outline" className="capitalize">{rp.difficulty}</Badge>
                              </button>
                            ))}
                          </div>
                        )}
                      </>

                    ) : (
                      <>
                        <AlertCircle className="w-10 h-10 text-destructive mx-auto" />
                        <p className="text-lg font-semibold text-foreground">
                          Not quite — Score: {score}%
                        </p>
                        <p className="text-sm text-muted-foreground">
                          You need at least {QUIZ_PASS_THRESHOLD}% to finish. Review the
                          explanations above and try again.
                        </p>
                        <Button
                          variant="outline"
                          className="mt-2"
                          onClick={() => {
                            setQuizAnswers({});
                            setQuizSubmitted(false);
                            window.scrollTo(0, 0);
                          }}
                        >
                          <RotateCcw className="w-4 h-4 mr-2" />
                          Retake Quiz
                        </Button>
                      </>
                    )}
                  </div>
                );
              })()}

            </div>
          )}

          {/* Navigation */}
          <div className="mt-8 flex justify-between">
            <Button variant="outline" onClick={handleBack}>
              <ArrowLeft className="w-4 h-4 mr-2" />
              {currentStage === 0 ? "Back to Learn" : "Previous"}
            </Button>
            {(() => {
              if (current.type === "practice" && current.index !== undefined && hasQuiz) {
                const decisionPoints = practiceScenarios[current.index].decision_points;
                if (!Array.isArray(decisionPoints) || decisionPoints.length === 0) return null;
              }
              const videoKey =
                current.type === "intro" && hasVideo
                  ? `intro${videoStamp(module.video_url)}`
                  : current.type === "section" &&
                    current.index !== undefined &&
                    sections[current.index].video_url
                  ? `section-${current.index}${videoStamp(sections[current.index].video_url)}`
                  : null;
              const videoBlocked = videoKey !== null && !watchedVideos.has(videoKey);
              const isQuizStage = current.type === "quiz";
              const quizBlocked =
                isQuizStage &&
                hasQuiz &&
                (!quizSubmitted || calculateScore() < QUIZ_PASS_THRESHOLD);
              const blocked = videoBlocked || quizBlocked;
              const title = videoBlocked
                ? "Finish watching the video first"
                : quizBlocked
                ? !quizSubmitted
                  ? "Submit the quiz first"
                  : `Score ${QUIZ_PASS_THRESHOLD}% or higher to complete`
                : undefined;
              return (
                <Button onClick={handleNext} disabled={blocked} title={title}>
                  {currentStage === totalStages - 1
                    ? roleplays.length > 0
                      ? "Complete & Start Roleplay"
                      : "Complete Module"
                    : "Continue"}
                  {currentStage < totalStages - 1 && <ArrowRight className="w-4 h-4 ml-2" />}
                </Button>
              );
            })()}

          </div>
        </div>
      </AppLayout>
    </AuthGuard>
  );
}
