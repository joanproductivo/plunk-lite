// @vitest-environment happy-dom
import {Dialog, DialogContent, DialogTitle} from '@plunk/ui';
import {act, type ReactNode, useState} from 'react';
import {createRoot, type Root} from 'react-dom/client';
import {SWRConfig} from 'swr';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {EventNameInput} from '../EventNameInput';
import {TemplateSearchPicker} from '../TemplateSearchPicker';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true;

const TEMPLATES = [
  {id: 't1', name: 'Welcome', type: 'MARKETING'},
  {id: 't2', name: 'Receipt', type: 'TRANSACTIONAL'},
];

let root: Root;
let onChange: ReturnType<typeof vi.fn<(value: string) => void>>;
const onDialogChange = vi.fn();

/** In a dialog, as the pages use them */
async function render(picker: (value: string, change: (value: string) => void) => ReactNode, initial = '') {
  function Page() {
    const [value, setValue] = useState(initial);
    return (
      <Dialog open onOpenChange={onDialogChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Settings</DialogTitle>
          {picker(value, next => {
            onChange(next);
            setValue(next);
          })}
        </DialogContent>
      </Dialog>
    );
  }
  const fetcher = async (url: string) => {
    if (url === '/events/names') return {eventNames: ['order.paid', 'user.signup.free', 'user.signup']};
    const search = new URLSearchParams(url.split('?')[1]).get('search')?.toLowerCase() ?? '';
    const data = TEMPLATES.filter(template => template.name.toLowerCase().includes(search));
    return {data, total: data.length};
  };
  await act(async () =>
    root.render(
      <SWRConfig value={{provider: () => new Map(), fetcher, dedupingInterval: 0}}>
        <Page />
      </SWRConfig>,
    ),
  );
  await act(async () => trigger().click());
}

const trigger = () => document.querySelector<HTMLButtonElement>('#picker')!;
const search = () => document.querySelector<HTMLInputElement>('[cmdk-input]');
const options = () => [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].map(item => item.textContent);

async function type(text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(search(), text);
    search()!.dispatchEvent(new Event('input', {bubbles: true}));
  });
}
const press = (key: string) =>
  act(async () => {
    search()!.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}));
  });

beforeEach(() => {
  onChange = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe('EventNameInput', () => {
  const open = (initial?: string) =>
    render(
      (value, change) => <EventNameInput id="picker" value={value} onChange={change} placeholder="An event" />,
      initial,
    );

  it('offers the tracked events, and picks the one clicked', async () => {
    await open();
    expect(options()).toEqual(['order.paid', 'user.signup.free', 'user.signup']);

    await act(async () => document.querySelectorAll<HTMLElement>('[cmdk-item]')[0]!.click());

    expect(onChange).toHaveBeenCalledWith('order.paid');
    expect(trigger().textContent).toBe('order.paid');
    expect(search()).toBeNull();
  });

  it('takes with Enter the name as typed, not a longer one that contains it', async () => {
    await open();
    await type('user.sign');
    expect(options()).toEqual(['Use “user.sign”', 'user.signup.free', 'user.signup']);

    await press('Enter');

    expect(onChange).toHaveBeenCalledWith('user.sign');
  });

  it('takes with Enter a tracked event typed whole, though a more used one contains it', async () => {
    await open();
    await type('user.signup');
    await press('Enter');

    expect(onChange.mock.calls).toEqual([['user.signup']]);
  });

  it('keeps what was typed on a click outside', async () => {
    await open('order.paid');
    await type(' cart.left ');
    // The popover listens for clicks outside from the next tick on
    await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
    await act(async () => {
      document.body.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
    });

    expect(onChange.mock.calls).toEqual([['cart.left']]);
    expect(trigger().textContent).toBe('cart.left');
  });

  it('drops what was typed on Escape, without closing the dialog', async () => {
    await open('order.paid');
    await type('cart.left');
    await press('Escape');

    expect(search()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger().textContent).toBe('order.paid');
    expect(onDialogChange).not.toHaveBeenCalled();
  });
});

describe('TemplateSearchPicker', () => {
  it('shows the name of the saved template, searches, and picks the first result with Enter', async () => {
    await render(
      (value, change) => <TemplateSearchPicker id="picker" value={value} initialName="Welcome" onChange={change} />,
      't1',
    );
    expect(trigger().textContent).toBe('Welcome');
    await vi.waitFor(() => expect(options()).toHaveLength(2));

    await type('rec');
    await vi.waitFor(() => expect(options()).toEqual(['ReceiptTRANSACTIONAL']));
    await press('Enter');

    expect(onChange).toHaveBeenCalledWith('t2');
    expect(trigger().textContent).toBe('Receipt');
  });

  it('does not pick from the previous results before the search answers', async () => {
    await render((value, change) => <TemplateSearchPicker id="picker" value={value} onChange={change} />);
    await vi.waitFor(() => expect(options()).toHaveLength(2));

    await type('rec');
    await press('Enter');

    expect(onChange).not.toHaveBeenCalled();
  });
});
