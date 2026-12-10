import assert from 'node:assert/strict';
import test from 'node:test';
import { CommerceHeader, SegmentedLocaleSwitch } from '../dist/index.js';

const languages = {
  label: 'Language',
  value: 'nl',
  options: [
    { code: 'en', label: 'English', shortLabel: 'EN' },
    { code: 'nl', label: 'Nederlands', shortLabel: 'NL' },
  ],
  onChange() {},
};

test('renders a controlled group with language labels and the chosen value', () => {
  const values = [];
  const group = SegmentedLocaleSwitch({ ...languages, onChange: (value) => values.push(value) });
  assert.equal(group.props.role, 'group');
  assert.equal(group.props['aria-label'], 'Language');
  const buttons = group.props.children.map((button) => button.props);
  assert.deepEqual(buttons.map(({ lang }) => lang), ['en', 'nl']);
  assert.deepEqual(buttons.map((button) => button['aria-pressed']), [false, true]);
  assert.equal(buttons[1]['aria-label'], 'NL — Nederlands');
  assert.equal(buttons[1].children, 'NL');
  buttons[0].onClick();
  assert.deepEqual(values, ['en']);
  assert.equal(buttons[1]['aria-pressed'], true);
});

test('both scales keep the same slots and the trailing action can be absent', () => {
  const brand = { href: '/shop', image: '/logo.svg', label: 'Shop' };
  const shared = { brand, context: 'Catalogue', search: 'Search', languages };
  const touch = CommerceHeader({ ...shared, scale: 'touch' });
  const compact = CommerceHeader({ ...shared, trailing: 'Account' });
  assert.equal(touch.props['data-scale'], 'touch');
  assert.equal(compact.props['data-scale'], 'compact');
  const [logo, context, actions] = touch.props.children.props.children;
  assert.equal(logo.props.href, brand.href);
  assert.equal(logo.props['aria-label'], brand.label);
  assert.equal(context.props.children, shared.context);
  const [search, localeSwitch, trailing] = actions.props.children;
  assert.equal(search, shared.search);
  assert.equal(localeSwitch.type, SegmentedLocaleSwitch);
  assert.equal(trailing, undefined);
  assert.equal(compact.props.children.props.children[2].props.children[2], 'Account');
});

test('wraps zero in the context slot and omits the slot when context is absent', () => {
  const brand = { href: '/shop', image: '/logo.svg', label: 'Shop' };
  const getContext = (context) => CommerceHeader({ brand, context, languages }).props.children.props.children[1];

  const zero = getContext(0);
  assert.equal(zero.props.className, 'ryl-commerce-context');
  assert.equal(zero.props.children, 0);
  for (const context of [undefined, null, false, true, '']) {
    assert.equal(getContext(context), false);
  }
});

test('a brand action can return home without navigating and can be disabled', () => {
  let activations = 0;
  const brand = {
    image: '/logo.svg',
    label: 'Home',
    onActivate: () => { activations += 1; },
  };
  const [action] = CommerceHeader({ brand, languages }).props.children.props.children;
  assert.equal(action.type, 'button');
  assert.equal(action.props.type, 'button');
  assert.equal(action.props.href, undefined);
  assert.equal(action.props['aria-label'], 'Home');
  action.props.onClick();
  assert.equal(activations, 1);

  const [disabled] = CommerceHeader({ brand: { ...brand, disabled: true }, languages }).props.children.props.children;
  assert.equal(disabled.props.disabled, true);
});
