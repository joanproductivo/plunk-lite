/* eslint-disable @typescript-eslint/no-explicit-any */
import type {AvailableField} from '@plunk/types';
import {Button, IconSpinner, Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@plunk/ui';
import {AlertTriangle, Info, Plus, Trash2} from 'lucide-react';
import {useMemo, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';

import {parseCustomValue} from '../../lib/customData';
import {conditionFieldMayBeMissing, leavesOutMissing} from '../../lib/segments';
import {conditionField as savedConditionField, getStepConfig} from '../../lib/workflowProblems';

import {type EditStepDialogProps, type StepWithTemplate, StepDialogShell, useStepUpdate} from './shared';

type FieldType = 'string' | 'number' | 'boolean' | 'date';
type ConditionMode = 'binary' | 'multi';

/** A condition's value: what its input shows and, until someone changes it, the value it was saved with */
interface ValueInput {
  text: string;
  saved?: unknown;
}

interface BranchInput {
  id: string;
  name: string;
  operator: string;
  value: ValueInput;
}

interface OperatorOption {
  value: string;
  label: string;
  types: FieldType[];
}

const ALL_OPERATORS: OperatorOption[] = [
  {value: 'equals',             label: 'Equals',                 types: ['string', 'number', 'boolean', 'date']},
  {value: 'notEquals',          label: 'Not equals',             types: ['string', 'number', 'boolean', 'date']},
  {value: 'contains',           label: 'Contains',               types: ['string']},
  {value: 'notContains',        label: 'Does not contain',       types: ['string']},
  {value: 'greaterThan',        label: 'Greater than',           types: ['number', 'date']},
  {value: 'lessThan',           label: 'Less than',              types: ['number', 'date']},
  {value: 'greaterThanOrEqual', label: 'Greater than or equal',  types: ['number', 'date']},
  {value: 'lessThanOrEqual',    label: 'Less than or equal',     types: ['number', 'date']},
  {value: 'exists',             label: 'Exists',                 types: ['string', 'number', 'boolean', 'date']},
  {value: 'notExists',          label: 'Does not exist',         types: ['string', 'number', 'boolean', 'date']},
];

const NO_VALUE_OPERATORS = ['exists', 'notExists'];

function getOperatorsForType(fieldType: string): OperatorOption[] {
  return ALL_OPERATORS.filter(op => op.types.includes(fieldType as FieldType));
}

const valueInput = (saved: unknown): ValueInput => ({text: String(saved ?? ''), saved});

/**
 * The value to save. Conditions compare by type (5 is not "5"), so a typed value takes the type of
 * its field; that of an event field is not known, so it is read from what was typed. A value nobody
 * changed stays as it was saved while the condition is on the same field.
 */
function conditionValueToSave(value: ValueInput, field: string, type: string | undefined, sameField: boolean): unknown {
  const {text} = value;
  if (sameField && value.saved !== undefined) return value.saved;
  // Plunk Lite: a date is a day, as in segments
  if (type === 'date') return /^\d{4}-\d{2}-\d{2}T/.test(text) ? text.slice(0, 10) : text;
  if (type === undefined || type === 'boolean' || field.startsWith('event.')) return parseCustomValue(text);
  return type === 'number' && text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text;
}

function extractInitialBranches(config: Record<string, unknown>): BranchInput[] {
  if (config.mode === 'multi' && Array.isArray(config.branches)) {
    return (config.branches as any[]).map(b => ({
      id:       String(b.id ?? crypto.randomUUID().slice(0, 8)),
      name:     String(b.name ?? ''),
      operator: String(b.operator ?? 'equals'),
      value:    valueInput(b.value),
    }));
  }
  return [{id: crypto.randomUUID().slice(0, 8), name: '', operator: 'equals', value: {text: ''}}];
}

function hasMultiBranchConnections(step: StepWithTemplate): boolean {
  if (step.type !== 'CONDITION') return false;
  const config = getStepConfig(step);
  if (config.mode !== 'multi') return false;

  const transitions = (step as any).outgoingTransitions ?? [];
  return transitions.some((t: any) => {
    const condition = t.condition;
    if (condition && typeof condition === 'object' && 'branch' in condition) {
      const branch = String(condition.branch);
      return branch !== 'yes' && branch !== 'no';
    }
    return false;
  });
}

function hasBinaryConnections(step: StepWithTemplate): boolean {
  if (step.type !== 'CONDITION') return false;
  const config = getStepConfig(step);
  if (config.mode === 'multi') return false;

  const transitions = (step as any).outgoingTransitions ?? [];
  return transitions.some((t: any) => {
    const condition = t.condition;
    if (condition && typeof condition === 'object' && 'branch' in condition) {
      const branch = String(condition.branch);
      return branch === 'yes' || branch === 'no';
    }
    return false;
  });
}

export function ConditionStepDialog({step, workflowId, open, onOpenChange, onSuccess}: EditStepDialogProps) {
  const config = getStepConfig(step);

  const [name, setName] = useState(step.name);
  const [conditionMode, setConditionMode] = useState<ConditionMode>(config.mode === 'multi' ? 'multi' : 'binary');
  const [conditionField, setConditionField] = useState(savedConditionField(config));
  const [conditionOperator, setConditionOperator] = useState(String(config.operator ?? 'equals'));
  const [conditionValue, setConditionValue] = useState<ValueInput>(() => valueInput(config.value));
  const [conditionBranches, setConditionBranches] = useState<BranchInput[]>(() => extractInitialBranches(config));

  const {data: workflow} = useSWR<{triggerConfig: {eventName?: string} | null}>(
    workflowId ? `/workflows/${workflowId}` : null,
  );

  const triggerEventName = workflow?.triggerConfig?.eventName;
  const fieldsUrl = open
    ? triggerEventName
      ? `/workflows/fields?eventName=${encodeURIComponent(triggerEventName)}`
      : '/workflows/fields'
    : null;

  const {data: fieldsData, isLoading: loadingFields} = useSWR<{fields: string[]; typedFields: AvailableField[]}>(
    fieldsUrl,
    {revalidateOnFocus: false},
  );

  const availableFields: AvailableField[] = useMemo(() => {
    if (!fieldsData) return [];
    return (
      fieldsData.typedFields ??
      fieldsData.fields.map(f => ({field: f, type: 'string', category: 'Unknown'}))
    );
  }, [fieldsData]);

  const conditionFieldType = availableFields.find(f => f.field === conditionField)?.type;
  const toSave = (value: ValueInput) =>
    conditionValueToSave(value, conditionField, conditionFieldType, conditionField === savedConditionField(config));
  const namedBranches = conditionBranches.filter(b => b.name.trim());

  const {update, isSubmitting} = useStepUpdate(
    workflowId,
    step,
    conditionMode === 'multi'
      ? {
          mode: 'multi',
          field: conditionField,
          branches: namedBranches.map(b => ({
            id: b.id,
            name: b.name.trim(),
            operator: b.operator,
            value: toSave(b.value),
          })),
        }
      : {field: conditionField, operator: conditionOperator, value: toSave(conditionValue)},
  );

  const blocksMultiToBinary = hasMultiBranchConnections(step);
  const blocksBinaryToMulti = hasBinaryConnections(step);

  const currentFieldType = conditionFieldType ?? 'string';
  const validOperators = useMemo(() => getOperatorsForType(currentFieldType), [currentFieldType]);
  const needsValue = !NO_VALUE_OPERATORS.includes(conditionOperator);

  const handleModeChange = (newMode: ConditionMode) => {
    if (conditionMode === 'multi' && newMode === 'binary' && blocksMultiToBinary) return;
    if (conditionMode === 'binary' && newMode === 'multi' && blocksBinaryToMulti) return;
    setConditionMode(newMode);
  };

  const handleConditionFieldChange = (newField: string) => {
    const newFieldType = availableFields.find(f => f.field === newField)?.type ?? 'string';
    const newValidOperators = getOperatorsForType(newFieldType);

    setConditionField(newField);

    if (!newValidOperators.some(op => op.value === conditionOperator)) {
      setConditionOperator('equals');
    }

    if (newFieldType === 'boolean') {
      setConditionValue({text: 'true'});
    } else if (currentFieldType === 'boolean' && newFieldType !== 'boolean') {
      setConditionValue({text: ''});
    }
  };

  const updateBranch = (id: string, patch: Partial<BranchInput>) => {
    setConditionBranches(prev => prev.map(b => (b.id === id ? {...b, ...patch} : b)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Without the types of the fields a typed value could be saved as another type, and never match
    const values = conditionMode === 'multi' ? namedBranches.map(b => b.value) : [conditionValue];
    if (!fieldsData && values.some(value => value.saved === undefined && value.text !== '')) {
      toast.error(
        loadingFields
          ? 'The fields are still loading. Try again in a moment.'
          : 'Couldn’t load the fields, so the value can’t be saved. Reload the page and try again.',
      );
      return;
    }

    if (conditionMode === 'multi') {
      if (namedBranches.length === 0) {
        toast.error('At least one branch with a name is required');
        return;
      }
      if (!conditionField) {
        toast.error('Please select a field');
        return;
      }
    }

    const ok = await update(name);

    if (ok) {
      onOpenChange(false);
      onSuccess();
    }
  };

  const initialMode: ConditionMode = config.mode === 'multi' ? 'multi' : 'binary';
  const showWiringWarning =
    conditionMode !== initialMode &&
    !blocksMultiToBinary &&
    !blocksBinaryToMulti &&
    Array.isArray((step as any).outgoingTransitions) &&
    ((step as any).outgoingTransitions as unknown[]).length > 0;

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
      <div className="space-y-6">
        <div className="space-y-4">
          <ConditionModeToggle
            mode={conditionMode}
            onChange={handleModeChange}
            blocksMultiToBinary={blocksMultiToBinary}
            blocksBinaryToMulti={blocksBinaryToMulti}
            showWiringWarning={showWiringWarning}
          />

          <ConditionFieldPicker
            value={conditionField}
            onChange={handleConditionFieldChange}
            availableFields={availableFields}
            loading={loadingFields}
          />

          {conditionMode === 'binary' && (
            <BinaryCondition
              operator={conditionOperator}
              value={conditionValue.text}
              onOperatorChange={setConditionOperator}
              onValueChange={text => setConditionValue({text})}
              validOperators={validOperators}
              fieldType={currentFieldType}
              needsValue={needsValue}
              warnMissing={leavesOutMissing(conditionOperator) && conditionFieldMayBeMissing(conditionField)}
            />
          )}

          {conditionMode === 'multi' && (
            <MultiBranchEditor
              branches={conditionBranches}
              validOperators={validOperators}
              onUpdateBranch={updateBranch}
              onRemoveBranch={id => setConditionBranches(prev => prev.filter(b => b.id !== id))}
              onAddBranch={() =>
                setConditionBranches(prev => [
                  ...prev,
                  {id: crypto.randomUUID().slice(0, 8), name: '', operator: 'equals', value: {text: ''}},
                ])
              }
            />
          )}
        </div>
      </div>
    </StepDialogShell>
  );
}

interface ConditionModeToggleProps {
  mode: ConditionMode;
  onChange: (mode: ConditionMode) => void;
  blocksMultiToBinary: boolean;
  blocksBinaryToMulti: boolean;
  showWiringWarning: boolean;
}

function ConditionModeToggle({
  mode,
  onChange,
  blocksMultiToBinary,
  blocksBinaryToMulti,
  showWiringWarning,
}: ConditionModeToggleProps) {
  return (
    <div>
      <Label className="text-sm font-medium mb-2 block">Condition mode</Label>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onChange('binary')}
          disabled={mode === 'multi' && blocksMultiToBinary}
          className={`flex-1 px-3 py-2 rounded-lg border-2 text-sm font-medium transition-all ${
            mode === 'binary'
              ? 'border-neutral-900 bg-neutral-900 text-white'
              : mode === 'multi' && blocksMultiToBinary
                ? 'border-neutral-200 text-neutral-400 bg-neutral-50 cursor-not-allowed opacity-50'
                : 'border-neutral-200 text-neutral-700 hover:border-neutral-400 hover:bg-neutral-50'
          }`}
        >
          Simple (If/Else)
        </button>
        <button
          type="button"
          onClick={() => onChange('multi')}
          disabled={mode === 'binary' && blocksBinaryToMulti}
          className={`flex-1 px-3 py-2 rounded-lg border-2 text-sm font-medium transition-all ${
            mode === 'multi'
              ? 'border-neutral-900 bg-neutral-900 text-white'
              : mode === 'binary' && blocksBinaryToMulti
                ? 'border-neutral-200 text-neutral-400 bg-neutral-50 cursor-not-allowed opacity-50'
                : 'border-neutral-200 text-neutral-700 hover:border-neutral-400 hover:bg-neutral-50'
          }`}
        >
          Multi-branch (Switch)
        </button>
      </div>
      <p className="text-xs text-neutral-500 mt-1.5">
        {mode === 'binary'
          ? 'Evaluates a single condition with Yes/No paths'
          : 'Match a field against multiple values, each routing to its own branch'}
      </p>
      {blocksMultiToBinary && (
        <div className="mt-2 p-2 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
          <AlertTriangle className="h-3 w-3 inline mr-1" />
          Cannot switch to simple mode: branches have connected nodes. Disconnect all branch connections first.
        </div>
      )}
      {blocksBinaryToMulti && (
        <div className="mt-2 p-2 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800">
          <AlertTriangle className="h-3 w-3 inline mr-1" />
          Cannot switch to multi-branch mode: Yes/No branches have connected nodes. Disconnect all branch connections
          first.
        </div>
      )}
      {showWiringWarning && (
        <div className="mt-2 p-2 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
          <AlertTriangle className="h-3 w-3 inline mr-1" />
          Changing mode will disconnect existing branches. You will need to rewire them.
        </div>
      )}
    </div>
  );
}

interface ConditionFieldPickerProps {
  value: string;
  onChange: (value: string) => void;
  availableFields: AvailableField[];
  loading: boolean;
}

function ConditionFieldPicker({value, onChange, availableFields, loading}: ConditionFieldPickerProps) {
  const grouped = useMemo(() => {
    return availableFields.reduce<Record<string, AvailableField[]>>((acc, field) => {
      if (!acc[field.category]) acc[field.category] = [];
      acc[field.category]!.push(field);
      return acc;
    }, {});
  }, [availableFields]);

  return (
    <div>
      <Label htmlFor="editConditionField">Field to check
            <span className="text-red-500"> *</span>
          </Label>
      {loading ? (
        <div className="flex items-center gap-2 px-3 py-2 border border-neutral-200 rounded-lg text-sm text-neutral-500 mt-1.5">
          <IconSpinner size="sm" />
          Loading fields...
        </div>
      ) : availableFields.length > 0 ? (
        <Select value={value} onValueChange={onChange} required>
          <SelectTrigger id="editConditionField" className="mt-1.5">
            <SelectValue placeholder="Select a field…" />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(grouped).map(([category, fields]) => (
              <div key={category}>
                <div className="px-2 py-1.5 text-xs font-semibold text-neutral-500">{category}</div>
                {fields.map(field => (
                  <SelectItem key={field.field} value={field.field}>
                    <div className="flex items-center gap-2">
                      <span>{field.label ?? field.field.replace('contact.', '').replace('data.', '')}</span>
                      <span className="text-xs px-1.5 py-0.5 rounded bg-neutral-200 text-neutral-600 font-mono">
                        {field.type}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </div>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id="editConditionField"
          type="text"
          value={value}
          onChange={e => onChange(e.target.value)}
          required
          placeholder="e.g., contact.subscribed or contact.data.plan"
          className="mt-1.5"
        />
      )}
    </div>
  );
}

interface BinaryConditionProps {
  operator: string;
  value: string;
  onOperatorChange: (value: string) => void;
  onValueChange: (value: string) => void;
  validOperators: OperatorOption[];
  fieldType: string;
  needsValue: boolean;
  /** Plunk Lite: the operator sends contacts without the field down the No branch */
  warnMissing: boolean;
}

function BinaryCondition({
  operator,
  value,
  onOperatorChange,
  onValueChange,
  validOperators,
  fieldType,
  needsValue,
  warnMissing,
}: BinaryConditionProps) {
  return (
    <>
      <div>
        <Label htmlFor="editConditionOperator">Operator</Label>
        <Select value={operator} onValueChange={onOperatorChange}>
          <SelectTrigger id="editConditionOperator" className="mt-1.5">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {validOperators.map(op => (
              <SelectItem key={op.value} value={op.value}>
                {op.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {warnMissing && (
          <div className="mt-2 p-2 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
            <AlertTriangle className="h-3 w-3 inline mr-1" />
            Contacts without this field take the No branch.
          </div>
        )}
      </div>

      {needsValue && (
        <div>
          <Label htmlFor="editConditionValue">Value</Label>
          <ConditionValueInput fieldType={fieldType} value={value} onChange={onValueChange} />
        </div>
      )}
    </>
  );
}

interface ConditionValueInputProps {
  fieldType: string;
  value: string;
  onChange: (value: string) => void;
}

function ConditionValueInput({fieldType, value, onChange}: ConditionValueInputProps) {
  if (fieldType === 'boolean') {
    return (
      <Select value={value || 'true'} onValueChange={onChange}>
        <SelectTrigger id="editConditionValue" className="mt-1.5">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="true">True</SelectItem>
          <SelectItem value="false">False</SelectItem>
        </SelectContent>
      </Select>
    );
  }

  const inputType = fieldType === 'number' ? 'number' : fieldType === 'date' ? 'date' : 'text';
  const placeholder =
    fieldType === 'number' ? 'e.g., 100' : fieldType === 'date' ? '' : 'e.g., premium, active';

  return (
    <Input
      id="editConditionValue"
      type={inputType}
      value={fieldType === 'date' ? value.split('T')[0] : value}
      onChange={e => onChange(e.target.value)}
      required
      placeholder={placeholder}
      className="mt-1.5"
    />
  );
}

interface MultiBranchEditorProps {
  branches: BranchInput[];
  validOperators: OperatorOption[];
  onUpdateBranch: (id: string, patch: Partial<BranchInput>) => void;
  onRemoveBranch: (id: string) => void;
  onAddBranch: () => void;
}

function MultiBranchEditor({branches, validOperators, onUpdateBranch, onRemoveBranch, onAddBranch}: MultiBranchEditorProps) {
  return (
    <div className="space-y-3">
      <Label>Branches</Label>
      <p className="text-xs text-neutral-500">
        Each branch defines a condition. The first matching branch is taken. Contacts not matching any branch follow the
        Default path.
      </p>

      {branches.map((branch, idx) => (
        <div key={branch.id} className="p-3 border border-neutral-200 rounded-lg space-y-3 bg-neutral-50/50">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-neutral-500">Branch {idx + 1}</span>
            {branches.length > 1 && (
              <Button
                type="button"
                variant="destructiveGhost"
                size="icon"
                className="h-7 w-7"
                onClick={() => onRemoveBranch(branch.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            )}
          </div>

          <div>
            <Label className="text-xs">Name
            <span className="text-red-500"> *</span>
          </Label>
            <Input
              type="text"
              value={branch.name}
              onChange={e => onUpdateBranch(branch.id, {name: e.target.value})}
              placeholder="e.g., Premium, Free, Enterprise"
              className="mt-1 h-8 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label className="text-xs">Operator</Label>
              <Select
                value={branch.operator}
                onValueChange={val => onUpdateBranch(branch.id, {operator: val})}
              >
                <SelectTrigger className="mt-1 h-8 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {validOperators.map(op => (
                    <SelectItem key={op.value} value={op.value}>
                      {op.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {!NO_VALUE_OPERATORS.includes(branch.operator) && (
              <div>
                <Label className="text-xs">Value</Label>
                <Input
                  type="text"
                  value={branch.value.text}
                  onChange={e => onUpdateBranch(branch.id, {value: {text: e.target.value}})}
                  placeholder="Value…"
                  className="mt-1 h-8 text-sm"
                />
              </div>
            )}
          </div>
        </div>
      ))}

      {branches.length < 20 && (
        <button
          type="button"
          onClick={onAddBranch}
          className="flex items-center gap-1.5 text-sm text-neutral-700 hover:text-neutral-900 font-medium"
        >
          <Plus className="h-3.5 w-3.5" />
          Add branch
        </button>
      )}

      <div className="p-2 bg-neutral-100 rounded-lg text-xs text-neutral-600 flex items-start gap-2">
        <Info className="h-3.5 w-3.5 mt-0.5 flex-shrink-0" />
        <span>
          Branches are evaluated in order. The first match wins. Contacts not matching any branch will follow the{' '}
          <strong>Default</strong> path.
        </span>
      </div>
    </div>
  );
}
