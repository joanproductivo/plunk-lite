import {canScopeWaitToExecution} from '@plunk/shared';
import {
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@plunk/ui';
import {useState} from 'react';
import {toast} from 'sonner';

import {getStepConfig} from '../../lib/workflowProblems';
import {EventNameInput} from '../EventNameInput';

import {type EditStepDialogProps, StepDialogShell, useStepUpdate} from './shared';

type TimeUnit = 'minutes' | 'hours' | 'days';

const SECONDS_PER_UNIT: Record<TimeUnit, number> = {
  minutes: 60,
  hours:   60 * 60,
  days:    60 * 60 * 24,
};

const MAX_BY_UNIT: Record<TimeUnit, number> = {
  minutes: 525600,
  hours:   8760,
  days:    365,
};

function isTimeUnit(value: unknown): value is TimeUnit {
  return value === 'minutes' || value === 'hours' || value === 'days';
}

function deriveTimeoutAmountUnit(timeoutSeconds: number): {amount: string; unit: TimeUnit} {
  if (timeoutSeconds === 0) return {amount: '0', unit: 'days'};
  if (timeoutSeconds % SECONDS_PER_UNIT.days === 0) {
    return {amount: String(timeoutSeconds / SECONDS_PER_UNIT.days), unit: 'days'};
  }
  if (timeoutSeconds % SECONDS_PER_UNIT.hours === 0) {
    return {amount: String(timeoutSeconds / SECONDS_PER_UNIT.hours), unit: 'hours'};
  }
  if (timeoutSeconds % SECONDS_PER_UNIT.minutes === 0) {
    return {amount: String(timeoutSeconds / SECONDS_PER_UNIT.minutes), unit: 'minutes'};
  }
  // At least one: a 0 would read as no time limit
  return {amount: String(Math.max(1, Math.round(timeoutSeconds / SECONDS_PER_UNIT.minutes))), unit: 'minutes'};
}

export function WaitForEventStepDialog({step, workflowId, open, onOpenChange, onSuccess}: EditStepDialogProps) {
  const config = getStepConfig(step);

  // Without a timeout, or with 0, the wait has no time limit; only a new step proposes one day
  const initialTimeout = deriveTimeoutAmountUnit(Number(config.timeout) || (config.eventName ? 0 : 86400));
  const initialUnit: TimeUnit = isTimeUnit(initialTimeout.unit) ? initialTimeout.unit : 'days';

  const [name, setName] = useState(step.name);
  const [eventName, setEventName] = useState(String(config.eventName ?? ''));
  const [timeoutAmount, setTimeoutAmount] = useState(initialTimeout.amount);
  const [timeoutUnit, setTimeoutUnit] = useState<TimeUnit>(initialUnit);
  const [onlyThisExecution, setOnlyThisExecution] = useState(config.scope === 'execution');

  const amount = parseInt(timeoutAmount, 10);
  // A time limit this dialog can't show whole (90 seconds) stays as it was unless it is changed
  const timeout =
    typeof config.timeout === 'number' && timeoutAmount === initialTimeout.amount && timeoutUnit === initialUnit
      ? config.timeout
      : amount > 0
        ? amount * SECONDS_PER_UNIT[timeoutUnit]
        : 0;
  // The scope only applies to email events an execution's own emails produce
  const scoped = onlyThisExecution && canScopeWaitToExecution(eventName);

  const {update, isSubmitting} = useStepUpdate(workflowId, step, {
    eventName,
    timeout,
    ...(scoped ? {scope: 'execution'} : {}),
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!eventName) {
      toast.error('Event name is required');
      return;
    }

    if (amount > MAX_BY_UNIT[timeoutUnit]) {
      toast.error(`Timeout cannot exceed 365 days (${MAX_BY_UNIT[timeoutUnit]} ${timeoutUnit})`);
      return;
    }

    const ok = await update(name);

    if (ok) {
      onOpenChange(false);
      onSuccess();
    }
  };

  return (
    <StepDialogShell
      step={step}
      open={open}
      onOpenChange={onOpenChange}
      name={name}
      onNameChange={setName}
      onSubmit={handleSubmit}
      isSubmitting={isSubmitting}
    >
      <div className="space-y-4">
        <div>
          <Label htmlFor="editEventName" className="mb-1.5 block">
            Event name
          </Label>
          <EventNameInput
            id="editEventName"
            value={eventName}
            onChange={setEventName}
            placeholder="e.g., email.click, user.upgraded"
          />
        </div>

        {canScopeWaitToExecution(eventName) && (
          <div className="flex items-start gap-3 p-4 bg-neutral-50 rounded-lg border border-neutral-200">
            <Switch id="editEventScope" checked={onlyThisExecution} onCheckedChange={setOnlyThisExecution} />
            <div className="flex-1">
              <Label htmlFor="editEventScope" className="font-medium cursor-pointer">
                Only emails from this execution
              </Label>
              <p className="text-xs text-neutral-500 mt-1">
                Count the event only for emails this workflow sent to the contact in this execution. Otherwise any email
                the contact receives counts. Set a timeout too, in case the email is never sent or opened.
              </p>
            </div>
          </div>
        )}

        <div>
          <Label htmlFor="editEventTimeoutAmount">Timeout (optional)</Label>
          <div className="flex gap-2 mt-1.5">
            <Input
              id="editEventTimeoutAmount"
              type="number"
              value={timeoutAmount}
              onChange={e => setTimeoutAmount(e.target.value)}
              placeholder="1"
              min="0"
              max={MAX_BY_UNIT[timeoutUnit]}
              className="flex-1"
            />
            <Select value={timeoutUnit} onValueChange={value => setTimeoutUnit(value as TimeUnit)}>
              <SelectTrigger className="w-[120px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="minutes">Minutes</SelectItem>
                <SelectItem value="hours">Hours</SelectItem>
                <SelectItem value="days">Days</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-neutral-500 mt-1.5">
            If not received, the workflow continues after this time. Set it to 0 to wait until the event arrives, with
            no time limit; until then the execution stays active.
          </p>
        </div>
      </div>
    </StepDialogShell>
  );
}
