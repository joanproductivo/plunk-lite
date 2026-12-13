import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {renderEngine} from '../template/engine.js';
import {
  clearTemplateCache,
  compileTemplate,
  renderSubjectTemplate,
  renderTemplate,
  renderTextTemplate,
} from '../template/index.js';

/** As JSON brings it: an object String() throws on. */
const noText: unknown = JSON.parse('{"toString": "x"}');

/**
 * Plunk Lite: what one contact's data breaks is left blank for that contact, and the next ones get
 * the template as written. One failure used to send every later recipient through the fallback.
 */
describe('a template some contact data cannot render', () => {
  beforeEach(() => {
    clearTemplateCache();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Each look at the clock takes `step` ms, so a slow render is as slow on any machine. */
  function slowClock(step: number) {
    let now = 0;
    return vi.spyOn(performance, 'now').mockImplementation(() => (now += step));
  }

  const greeting = 'Hi {{name}}{% if plan == "pro" %}, you are {{plan | upcase}}{% endif %}.';

  it.each([
    ['body', renderTemplate],
    ['subject', renderSubjectTemplate],
    ['webhook text', renderTextTemplate],
  ])('leaves a value with no text form blank, for that contact only (%s)', (_mode, render) => {
    expect(render(greeting, {name: noText, plan: 'pro'})).toBe('Hi , you are PRO.');
    expect(render(greeting, {name: 'Ann', plan: 'pro'})).toBe('Hi Ann, you are PRO.');
    expect(render(greeting, {})).toBe('Hi .');
  });

  it('keeps a compiled template working for the rest of a batch', () => {
    const compiled = compileTemplate(greeting);

    expect(compiled.render({name: [noText], plan: 'pro'})).toBe('Hi , you are PRO.');
    expect(compiled.render({name: 'Ann', plan: 'pro'})).toBe('Hi Ann, you are PRO.');
  });

  it.each([
    ['a stray % in url_decode', '{{ v | url_decode }}|{{ n | upcase }}', {v: '100%'}, {v: 'a%20b'}, 'a b|B'],
    ['a missing list', '{{ v | array_to_sentence_string }}|{{ n | upcase }}', {}, {v: ['x', 'y']}, 'x and y|B'],
    ['half an emoji in url_encode', '{{ v | slice: 0 | url_encode }}|{{ n | upcase }}', {v: '😀'}, {v: 'a'}, 'a|B'],
    ['a range too long', '{% for i in (1..v) %}*{% endfor %}|{{ n | upcase }}', {v: 1e12}, {v: 3}, '***|B'],
  ])('survives %s', (_case, template, bad, good, expected) => {
    expect(renderTemplate(template, {...bad, n: 'a'})).toBe('|A');
    expect(renderTemplate(template, {...good, n: 'b'})).toBe(expected);
  });

  it('keeps the failure inside its loop, condition or capture', () => {
    expect(renderTemplate('{% for i in v %}<li>{{ i | url_decode }}</li>{% endfor %}', {v: ['a', '%', 'c']})).toBe(
      '<li>a</li><li></li><li>c</li>',
    );
    expect(renderTemplate('{% if n %}<b>{{ v }}</b>{% endif %}!', {n: 1, v: noText})).toBe('<b></b>!');
    expect(renderTemplate('{% capture g %}Hi {{ v }}{{ n }}{% endcapture %}{{ g }}!', {n: 1, v: noText})).toBe('Hi 1!');
  });

  it('does not leave the names of a failed filter over those of the loop', () => {
    const groups =
      '{% for x in v %}{% assign g = x.list | group_by_exp: "x", "x.c | url_decode" %}{{ x.n }},{% endfor %}';
    const list = [{n: 'inner', c: '%'}];
    expect(
      renderTemplate(groups, {
        v: [
          {n: 'a', list},
          {n: 'b', list},
        ],
      }),
    ).toBe('a,b,');
  });

  // With `| raw`, what the template was to set would come out of the contact's data unescaped
  it.each([
    [
      'a condition that fails',
      '{% if v > 1 %}{% assign x = "a" %}{% else %}{% capture x %}b{% endcapture %}{% endif %}',
      {v: noText},
    ],
    [
      'a condition inside another',
      '{% unless v > 1 %}{% if n %}{% assign x = "a" %}{% endif %}{% endunless %}',
      {v: noText},
    ],
    ['a case', '{% case v | url_decode %}{% when "a" %}{% assign x = "a" %}{% endcase %}', {v: '100%'}],
    ['a loop', '{% for i in (1..v) %}{% assign x = i %}{% endfor %}', {v: 1e12}],
    ['an assign', '{% assign x = v | url_decode | escape %}', {v: '100%'}],
    ['a second assign of the same name', '{% assign x = x | url_decode | escape %}', {}],
  ])('does not read from the contact what %s was to set', (_case, template, data) => {
    expect(renderTemplate(`${template}[{{ x | raw }}]`, {x: '<a href="//evil.example">100%</a>', n: 1, ...data})).toBe(
      '[]',
    );
  });

  it('does not keep in a loop what the turn before set', () => {
    expect(
      renderTemplate('{% for i in v %}{% assign x = i | url_decode %}{{ x }},{% endfor %}', {v: ['a', '%', 'c']}),
    ).toBe('a,,c,');
  });

  it('writes a list as a sentence, and anything else as it is', () => {
    const template = '[{{ v | array_to_sentence_string: "or" }}]';
    expect(renderTemplate(template, {v: ['a', 'b', 'c']})).toBe('[a, b, or c]');
    expect(renderTemplate(template, {v: 'yoga, pilates'})).toBe('[yoga, pilates]');
    expect(renderTemplate(template, {v: {length: 3}})).toBe('[[object Object]]');
    expect(renderTemplate(template, {})).toBe('[]');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('still stops a loop at break and continue', () => {
    const template =
      '{% for i in (1..5) %}{% if i == 2 %}{% continue %}{% endif %}{% if i == 4 %}{% break %}{% endif %}{{ v }}{{ i }}{% endfor %}';
    expect(renderTemplate(template, {v: noText})).toBe('13');
  });

  it('escapes what does render', () => {
    const name = '<b>{{ x }}</b>';
    expect(renderTemplate('{{ v }}{{ name }}', {v: noText, name})).toBe(renderTemplate('{{ name }}', {name}));
    expect(renderSubjectTemplate('{{ v }}{{ name }}', {v: noText, name})).toBe('<b>{\u200b{\u200b x }}</b>');
  });

  it('keeps the template for the others when one contact runs it out of time', () => {
    const template = '{% for i in (1..v) %}{% for j in (1..v) %}x{% endfor %}{% endfor %}{{ n | upcase }}';

    renderTemplate(template, {v: 3000, n: 'a'});

    expect(renderTemplate(template, {v: 1, n: 'b'})).toBe('xB');
  });

  it('tries again, with less time and memory, for the contact that ran out of it', () => {
    vi.spyOn(renderEngine, 'renderSync').mockImplementationOnce(() => {
      throw new Error('template render limit exceeded');
    });
    const template = '{% for i in (1..v) %}x{% endfor %}{{ n | upcase }}';

    expect(renderTemplate(template, {v: 2_000_000, n: 'a'})).toBe('A');
    expect(renderTemplate(template, {v: 2, n: 'b'})).toBe('xxB');
  });

  it('gives less from then on to a template whose failures are slow', () => {
    const template =
      '{% for i in v %}{{ i | url_decode }}{% endfor %}{% assign r = (1..w) %}{{ r | size }}{{ n | upcase }}';
    const clock = slowClock(10);

    expect(renderTemplate(template, {v: Array(12).fill('%'), w: 1, n: 'a'})).toBe('1A');
    clock.mockRestore();

    // A range the full memory limit would take
    expect(renderTemplate(template, {w: 2_000_000, n: 'b'})).toBe('0B');
  });

  it('leaves its time and memory to a template whose failures are quick', () => {
    const template = '{{ v | url_decode }}{% assign r = (1..w) %}{{ r | size }}';

    expect(renderTemplate(template, {v: '%', w: 1})).toBe('1');
    expect(renderTemplate(template, {v: 'a', w: 2_000_000})).toBe('a2000000');
  });

  it('leaves its time to a slow template with no failures', () => {
    const template = '{% for i in (1..12) %}{{ i }}{% endfor %}{% assign r = (1..w) %}{{ r | size }}';
    const clock = slowClock(10);
    renderTemplate(template, {w: 1});
    clock.mockRestore();

    expect(renderTemplate(template, {w: 2_000_000})).toBe('1234567891011122000000');
  });

  it('keeps an eye on the time in a loop with nothing inside', () => {
    const template = '{% for i in (1..500) %}{% endfor %}{{ n }}';
    slowClock(10);
    expect(renderTemplate(template, {n: 'a'})).toBe('{% for i in (1..500) %}{% endfor %}a');
  });

  it('logs where in the template the time ran out', () => {
    slowClock(10);
    renderTemplate('{{ n }}\n{% for i in (1..500) %}{{ i }}{% endfor %}', {n: 'a'});

    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('line:2'));
  });

  it('logs once each thing that happens, however many contacts it happens to', () => {
    const template = `${greeting}{% for i in (1..v) %}{% endfor %}`;
    for (let i = 0; i < 20; i += 1) {
      renderTemplate(template, {name: noText, v: 1});
    }
    slowClock(10);
    renderTemplate(template, {v: 500});

    expect(vi.mocked(console.warn).mock.calls.map(([line]) => String(line).split(':')[0])).toEqual([
      '[TEMPLATE] Left blank the part of a template that failed',
      '[TEMPLATE] Failed to render template, falling back to plain variable substitution',
    ]);
  });
});
