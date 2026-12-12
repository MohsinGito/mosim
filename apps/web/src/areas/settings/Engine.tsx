import { Card, Segmented } from "@/kit";
import { BudgetInput, Group, RateInput, SettingRow, useSettings } from "./common";

/** Budgets (doc 10): per day, per task, what happens at the limit. */
export function Budgets() {
  const [settings, save] = useSettings();
  if (!settings) return null;
  return (
    <Group title="Limits" description="Empty means no limit. Spend is in Agents · Cost.">
      <Card className="grid divide-y divide-line">
        <SettingRow title="Per day" hint="All agent sessions in this project today (UTC).">
          <BudgetInput
            value={settings.budgets.perDay}
            onCommit={(v) => save({ budgets: { ...settings.budgets, perDay: v } })}
          />
        </SettingRow>
        <SettingRow
          title="Per task"
          hint="Every session of one release task. At the limit the task waits for you."
        >
          <BudgetInput
            value={settings.budgets.perTask}
            onCommit={(v) => save({ budgets: { ...settings.budgets, perTask: v } })}
          />
        </SettingRow>
        <SettingRow
          title="At the daily limit"
          hint="Pause: running sessions finish, no new ones start and the queue pauses. Stop: running sessions stop too."
        >
          <Segmented
            size="sm"
            label="At the limit"
            value={settings.budgetAction}
            onChange={(v) => save({ budgetAction: v })}
            options={[
              { value: "pause", label: "Pause queue" },
              { value: "stop", label: "Stop sessions" },
            ]}
          />
        </SettingRow>
      </Card>
      <GenRates />
    </Group>
  );
}

/** What paid generation costs (`mosim gen`): the rates Mosim prices ElevenLabs and Seedance at. */
function GenRates() {
  const [settings, save] = useSettings();
  if (!settings) return null;
  const rates = settings.genRates;
  const set = (key: string, v: number | null) => {
    const next: Record<string, number> = {};
    for (const [k, r] of Object.entries(rates)) if (k !== key && r !== undefined) next[k] = r;
    if (v !== null) next[key] = v;
    save({ genRates: next });
  };
  return (
    <Card className="mt-3 grid divide-y divide-line">
      <SettingRow
        title="ElevenLabs credit"
        hint="Sounds, music and voice are counted in your plan's credits. Your plan's price ÷ its credits; empty is the Creator plan ($22 for 121,000)."
      >
        <RateInput
          value={rates["elevenlabs.credit"]}
          placeholder="0.000182"
          unit="/ credit"
          onCommit={(v) => set("elevenlabs.credit", v)}
        />
      </SettingRow>
      <SettingRow
        title="Seedance"
        hint="Video is billed per token (Seedance 1.0 Pro by default). Your ModelArk price; empty is the list price."
      >
        <RateInput
          value={rates["seedance.seedance-1-0-pro-250528"]}
          placeholder="2.5"
          unit="/ M tokens"
          onCommit={(v) => set("seedance.seedance-1-0-pro-250528", v)}
        />
      </SettingRow>
    </Card>
  );
}
