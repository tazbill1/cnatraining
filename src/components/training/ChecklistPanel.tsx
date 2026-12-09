import { Check } from "lucide-react";
import { cnaChecklist, categoryLabels as cnaCategoryLabels } from "@/lib/checklist";
import { tradeAppraisalChecklist, vehicleSelectionChecklist } from "@/lib/tradeChecklist";
import { cricChecklist, cricCategoryLabels } from "@/lib/cricChecklist";
import { phoneChecklist, phoneCategoryLabels } from "@/lib/phoneChecklist";
import { phoneModule1Checklist, phoneModule1CategoryLabels } from "@/lib/phoneModule1Checklist";
import { filterChecklistByDifficulty } from "@/lib/difficulty";
import { cn } from "@/lib/utils";
import { Scenario } from "@/lib/scenarios";
import { Progress } from "@/components/ui/progress";
import { MIN_SALESPERSON_TURNS } from "@/lib/sessionRules";

interface ChecklistPanelProps {
  scenario: Scenario;
  checklistState: Record<string, boolean>;
  elapsedTime: string;
  onEndSession: () => void;
  /** Messages the rep still has to send before the session can be scored. */
  turnsToScore: number;
}

function getChecklistForScenario(scenario: Scenario) {
  const difficulty = scenario.difficulty;
  // C.R.I.C. checklist for objection-handling scenarios
  if (scenario.category === "objection-handling") {
    const checklist = filterChecklistByDifficulty(cricChecklist, difficulty);
    return {
      checklist,
      title: "C.R.I.C. Checklist",
      progressLabel: "Objection Handling Progress",
      grouped: Object.entries(cricCategoryLabels).map(([cat, label]) => ({
        category: cat,
        label,
        items: checklist.filter((item) => item.category === cat),
      })).filter((g) => g.items.length > 0),
    };
  }
  // Phone scenarios use the Module 1 beginner checklist (6 fundamentals)
  if (scenario.category === "inbound-call") {
    const checklist = filterChecklistByDifficulty(phoneModule1Checklist, difficulty);
    return {
      checklist,
      title: "Phone Call Basics",
      progressLabel: "Call Progress",
      grouped: Object.entries(phoneModule1CategoryLabels).map(([cat, label]) => ({
        category: cat,
        label,
        items: checklist.filter((item) => item.category === cat),
      })).filter((g) => g.items.length > 0),
    };
  }
  // Use trade checklist if the scenario has trade data (and is not objection-handling)
  if (scenario.customerName && scenario.tradeVehicle) {
    return {
      checklist: filterChecklistByDifficulty(tradeAppraisalChecklist, difficulty),
      title: "Trade Appraisal Checklist",
      progressLabel: "Appraisal Progress",
      grouped: null,
    };
  }
  // Default to CNA checklist
  return {
    checklist: filterChecklistByDifficulty(cnaChecklist, difficulty),
    title: "CNA Checklist",
    progressLabel: "CNA Progress",
    grouped: null,
  };
}

export function ChecklistPanel({
  scenario,
  checklistState,
  elapsedTime,
  onEndSession,
  turnsToScore,
}: ChecklistPanelProps) {
  const tooShort = turnsToScore > 0;
  const { checklist, title, progressLabel, grouped } = getChecklistForScenario(scenario);
  const completedCount = checklist.filter((item) => checklistState[item.id]).length;
  const progress = Math.round((completedCount / checklist.length) * 100);

  const groupedItems = grouped;

  return (
    <div className="w-full sm:w-80 sm:border-l border-border bg-card flex flex-col sm:h-full">
      {/* Scenario Info */}
      <div className="p-4 border-b border-border">
        <div className="flex items-center gap-3 mb-3">
          <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center">
            <scenario.icon className="w-6 h-6 text-primary" />
          </div>
          <div>
            <h3 className="font-semibold text-sm">{scenario.name}</h3>
            <p className="text-xs text-muted-foreground">{scenario.difficulty}</p>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{scenario.description}</p>
        {scenario.customerName && (
          <div className="mt-3 p-2.5 rounded-lg bg-muted/50 border border-border">
            <p className="text-xs font-medium text-foreground">Customer: {scenario.customerName}</p>
            {scenario.tradeVehicle && (
              <p className="text-xs text-muted-foreground">Trade: {scenario.tradeVehicle}</p>
            )}
            {scenario.tradeValue && (
              <p className="text-xs text-muted-foreground">ACV: <span className="font-semibold text-foreground">{scenario.tradeValue}</span></p>
            )}
          </div>
        )}
      </div>

      {/* Timer */}
      <div className="px-4 py-3 border-b border-border bg-muted/50">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">Elapsed Time</span>
          <span className="timer-display text-primary">{elapsedTime}</span>
        </div>
      </div>

      {/* Checklist Progress */}
      <div className="px-4 py-3 border-b border-border">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium">{progressLabel}</span>
          <span className="text-sm text-primary font-semibold">{progress}%</span>
        </div>
        <Progress value={progress} className="h-2" />
        <p className="text-xs text-muted-foreground mt-2">
          {completedCount} of {checklist.length} items completed
        </p>
      </div>

      {/* Checklist Items */}
      <div className="flex-1 overflow-auto p-4">
        <h4 className="text-sm font-semibold mb-3">{title}</h4>
        
        {groupedItems ? (
          // Grouped display for phone scenarios
          <div className="space-y-4">
            {groupedItems.map(({ category, label, items }) => (
              <div key={category}>
                <p className="text-xs font-medium text-muted-foreground mb-2">{label}</p>
                <div className="space-y-1">
                  {items.map((item) => {
                    const isComplete = checklistState[item.id];
                    return (
                      <div
                        key={item.id}
                        className={cn(
                          "flex items-center gap-3 py-1.5 px-2 rounded-lg transition-all duration-300",
                          isComplete ? "bg-success/10" : "hover:bg-muted/50"
                        )}
                      >
                        <div
                          className={cn(
                            "w-4 h-4 rounded-full flex items-center justify-center transition-all shrink-0",
                            isComplete
                              ? "bg-success text-success-foreground"
                              : "border-2 border-muted-foreground/30"
                          )}
                        >
                          {isComplete && <Check className="w-2.5 h-2.5" />}
                        </div>
                        <span
                          className={cn(
                            "text-xs transition-colors",
                            isComplete ? "text-success font-medium" : "text-muted-foreground"
                          )}
                        >
                          {item.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          // Flat display for CNA and trade scenarios
          <div className="space-y-1">
            {checklist.map((item) => {
              const isComplete = checklistState[item.id];
              return (
                <div
                  key={item.id}
                  className={cn(
                    "flex items-center gap-3 py-2 px-3 rounded-lg transition-all duration-300",
                    isComplete ? "bg-success/10" : "hover:bg-muted/50"
                  )}
                >
                  <div
                    className={cn(
                      "w-5 h-5 rounded-full flex items-center justify-center transition-all",
                      isComplete
                        ? "bg-success text-success-foreground"
                        : "border-2 border-muted-foreground/30"
                    )}
                  >
                    {isComplete && <Check className="w-3 h-3" />}
                  </div>
                  <span
                    className={cn(
                      "text-sm transition-colors",
                      isComplete ? "text-success font-medium" : "text-muted-foreground"
                    )}
                  >
                    {item.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* End Session Button */}
      <div className="p-4 border-t border-border">
        <button
          onClick={onEndSession}
          disabled={tooShort}
          aria-describedby={tooShort ? "end-session-hint" : undefined}
          className="w-full min-h-[48px] py-3 px-4 bg-destructive text-destructive-foreground rounded-lg font-medium hover:bg-destructive/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-destructive"
        >
          End Session
        </button>
        {tooShort && (
          <p id="end-session-hint" className="mt-2 text-xs text-muted-foreground text-center">
            Send at least {MIN_SALESPERSON_TURNS} messages to get scored ({turnsToScore} to go)
          </p>
        )}
      </div>
    </div>
  );
}
