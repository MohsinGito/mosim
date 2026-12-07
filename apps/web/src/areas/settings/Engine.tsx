import { Card, NumberField, Segmented, Switch } from "@/kit";
import { BudgetInput, Group, RateInput, SettingRow, useSettings } from "./common";

/** Checks (doc 10): the build after a session, commits, handoffs. */
export function Checks() {
  const [settings, save] = useSettings();
  if (!settings) return null;
  return (
    <Group
      title="Free checks"
      description="When an agent says it is done after changing game code, Mosim builds the game once and sends a failure back to it. Agents can run every check themselves (mosim check)."
    >
      <Card className="grid divide-y divide-line">
        <SettingRow
          title="How agents write game code"
          hint="Plain Phaser keeps literal values hand-editable. Plugin-first is only for comparing the two (plan doc 25, A9)."
        >
          <Segmented
            size="sm"
            label="Authoring"
            value={settings.authoring}
            onChange={(v) => save({ authoring: v as typeof settings.authoring })}
            options={[
              { value: "plain", label: "Plain Phaser" },
              { value: "plugin-first", label: "Plugin-first" },
            ]}
          />
        </SettingRow>
        <SettingRow
          title="Commit on accept"
          hint="Accepting a Review task commits the work with the task's title. Mosim never pushes."
        >
          <Switch
            label="Commit on accept"
            checked={settings.commitOnAccept}
            onChange={(v) => save({ commitOnAccept: v })}
          />
        </SettingRow>
        <SettingRow
          title="Handoff after"
          hint="Context size (tokens) after which a session writes a handoff note and a fresh one goes on. Never one huge context."
        >
          <NumberField
            label="tokens"
            value={settings.handoffTokens}
            min={20000}
            max={900000}
            step={10000}
            onCommit={(v) => save({ handoffTokens: v })}
            className="w-36"
          />
        </SettingRow>
      </Card>
    </Group>
  );
}

/** Direction (doc 10): auto-accept learned lines. */
export function DirectionSettings() {
  const [settings, save] = useSettings();
  if (!settings) return null;
  return (
    <Group title="Learned lines">
      <Card className="grid divide-y divide-line">
        <SettingRow
          title="Auto-accept learned lines"
          hint="When your own words asked for a general change (“all titles bigger”), save it straight to Direction instead of proposing it."
        >
          <Switch
            label="Auto-accept"
            checked={settings.autoAcceptLearned}
            onChange={(v) => save({ autoAcceptLearned: v })}
          />
        </SettingRow>
      </Card>
    </Group>
  );
}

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
