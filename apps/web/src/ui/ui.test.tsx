// The kit: a busy button, a secret's field and its error, the candle indicator at each size, a
// menu as wide as its rows, a banner put away, the switch and the segmented control.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, byLabel, cleanup, click, render } from '../app/testing.tsx';
import { Banner } from './Banner.tsx';
import { Button } from './Button.tsx';
import { candleLook, LoadingIndicator } from './LoadingIndicator.tsx';
import { MENU_PANEL } from './Menu.tsx';
import { Segmented } from './Segmented.tsx';
import { Switch } from './Switch.tsx';
import { TextField } from './TextField.tsx';

afterEach(cleanup);

describe('Button', () => {
  it('takes no press while busy, and shows the candle indicator', async () => {
    const pressed = vi.fn();
    render(
      <Button busy onClick={pressed}>
        Save
      </Button>,
    );
    const save = button('Save');
    expect(save.disabled).toBe(true);
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.querySelector('svg [data-candle]')).not.toBeNull();
    await click(save);
    expect(pressed).not.toHaveBeenCalled();
  });

  it('is a plain button unless it submits', () => {
    render(
      <>
        <Button>Plain</Button>
        <Button submit>Send</Button>
      </>,
    );
    expect(button('Plain').type).toBe('button');
    expect(button('Send').type).toBe('submit');
  });
});

describe('TextField', () => {
  it('hides a secret until its eye is pressed', async () => {
    render(<TextField label="Password" secret defaultValue="hunter2 hunter2" />);
    const field = byLabel('Password');
    expect(field.type).toBe('password');
    expect(field.getAttribute('autocapitalize')).toBe('off');
    await click(button('Show'));
    expect(field.type).toBe('text');
    expect(button('Hide').getAttribute('aria-pressed')).toBe('true');
  });

  it('says why a value cannot be used, read with the field', () => {
    render(
      <TextField label="Name" hint="What the list is called." error="Use at most 64 characters." />,
    );
    const field = byLabel('Name');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    const note = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('Use at most 64 characters.');
    expect(note?.getAttribute('role')).toBe('alert');
    expect(document.body.textContent).not.toContain('What the list is called.');
  });
});

describe('LoadingIndicator', () => {
  it('is three bare bodies small, has wicks from 20 and colours from 28', () => {
    expect(candleLook(16)).toEqual({ count: 3, wicks: false, colored: false });
    expect(candleLook(20)).toEqual({ count: 4, wicks: true, colored: false });
    expect(candleLook(28)).toEqual({ count: 4, wicks: true, colored: true });
    render(<LoadingIndicator size={40} label="Loading" />);
    const svg = document.querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('Loading');
    // One candle more than shows, scrolling in from the right.
    expect(svg?.querySelectorAll('[data-candle]')).toHaveLength(5);
    const fills = [...(svg?.querySelectorAll('rect') ?? [])].map((rect) =>
      rect.getAttribute('fill'),
    );
    expect(new Set(fills)).toEqual(new Set(['var(--md-up)', 'var(--md-down)']));
  });

  it('takes one colour when told, and is hidden from assistive technology without a label', () => {
    render(<LoadingIndicator size={14} color="currentColor" />);
    const svg = document.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    const fills = [...(svg?.querySelectorAll('rect') ?? [])].map((rect) =>
      rect.getAttribute('fill'),
    );
    expect(new Set(fills)).toEqual(new Set(['currentColor']));
  });
});

describe('Menu', () => {
  it('is as wide as its longest row, never a set width', () => {
    expect(MENU_PANEL).toContain('w-max');
    expect(MENU_PANEL).toContain('min-w-0');
    expect(MENU_PANEL.split(' ').filter((name) => /^w-\d/.test(name))).toEqual([]);
  });
});

describe('Banner', () => {
  it('has a close button only when it can be put away', async () => {
    const dismissed = vi.fn();
    const first = render(<Banner>Kept</Banner>);
    expect(first.container.querySelector('button')).toBeNull();
    first.unmount();
    render(<Banner onDismiss={dismissed}>Gone</Banner>);
    await click(button('Dismiss'));
    expect(dismissed).toHaveBeenCalledTimes(1);
  });
});

describe('form controls', () => {
  it('a switch says what it is and changes as it is pressed', async () => {
    const changed = vi.fn();
    render(<Switch label="Alert banners" checked={false} onChange={changed} />);
    const control = document.querySelector<HTMLButtonElement>('button[role="switch"]');
    if (control === null) throw new Error('no switch');
    expect(control.getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector(`label[for="${control.id}"]`)?.textContent).toBe('Alert banners');
    await click(control);
    expect(changed).toHaveBeenCalledWith(true);
  });

  it('a segmented control picks one choice', async () => {
    const changed = vi.fn();
    render(
      <Segmented
        label="Theme"
        value="dark"
        options={[
          { value: 'system', label: 'System' },
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
        ]}
        onChange={changed}
      />,
    );
    const group = document.querySelector('[aria-label="Theme"]');
    expect(group?.querySelectorAll('button')).toHaveLength(3);
    expect(button('Dark').getAttribute('data-state')).toBe('on');
    await click(button('Light'));
    expect(changed).toHaveBeenCalledWith('light');
  });
});
