import type {Json} from '@plunk/shared';
import {Button, Input, Label} from '@plunk/ui';
import {Plus, Trash2} from 'lucide-react';
import {useState} from 'react';

import {type CustomData, parseCustomValue} from '../lib/customData';

interface Pair {
  id: number;
  key: string;
  /** What the field shows. `value` is read from it only once it is edited. */
  text: string;
  value: Json;
}

interface KeyValueEditorProps {
  initialData?: CustomData | null;
  onChange: (data: CustomData | null) => void;
}

const asText = (value: Json) => (typeof value === 'string' ? value : JSON.stringify(value));

/** What stops the form from being sent: a value under no name, or two under one, would be lost */
function nameProblem(pair: Pair, pairs: Pair[]): string {
  if (pair.key.trim() === '') return pair.text === '' ? '' : 'Give the field a name, or remove it.';
  return pairs.some(other => other.id < pair.id && other.key === pair.key) ? 'Another field has this name.' : '';
}

/** Custom data fields, one row per field. A row without a name is left out of what it reports. */
export function KeyValueEditor({initialData, onChange}: KeyValueEditorProps) {
  const [pairs, setPairs] = useState<Pair[]>(() =>
    Object.entries(initialData ?? {}).map(([key, value], id) => ({id, key, text: asText(value), value})),
  );

  const change = (next: Pair[]) => {
    setPairs(next);
    const named = next.filter(pair => pair.key.trim() !== '');
    onChange(named.length > 0 ? Object.fromEntries(named.map(pair => [pair.key, pair.value])) : null);
  };

  const addPair = () =>
    change([...pairs, {id: Math.max(-1, ...pairs.map(pair => pair.id)) + 1, key: '', text: '', value: ''}]);

  const updatePair = (id: number, patch: Partial<Pair>) =>
    change(pairs.map(pair => (pair.id === id ? {...pair, ...patch} : pair)));

  const removePair = (id: number) => change(pairs.filter(pair => pair.id !== id));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label>Custom data</Label>
        <Button type="button" variant="outline" size="sm" onClick={addPair}>
          <Plus className="h-3 w-3" />
          Add field
        </Button>
      </div>

      {pairs.length === 0 ? (
        <div className="text-center py-8 border border-dashed border-neutral-200 rounded-lg bg-neutral-50">
          <p className="text-sm text-neutral-500">No custom fields yet</p>
          <p className="text-xs text-neutral-400 mt-1">Click &quot;Add Field&quot; to create custom data fields</p>
        </div>
      ) : (
        <div className="space-y-2">
          {pairs.map(pair => (
            <div key={pair.id} className="flex gap-2 items-start">
              <div className="flex-1">
                <Input
                  ref={input => input?.setCustomValidity(nameProblem(pair, pairs))}
                  type="text"
                  aria-label="Field name"
                  placeholder="e.g., plan"
                  value={pair.key}
                  onChange={e => updatePair(pair.id, {key: e.target.value})}
                  className="text-sm"
                />
              </div>
              <div className="flex-1">
                <Input
                  type="text"
                  aria-label="Field value"
                  placeholder="e.g., pro"
                  value={pair.text}
                  onChange={e => updatePair(pair.id, {text: e.target.value, value: parseCustomValue(e.target.value)})}
                  className="text-sm"
                />
              </div>
              <Button
                type="button"
                variant="destructiveGhost"
                size="icon"
                aria-label="Remove field"
                onClick={() => removePair(pair.id)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
