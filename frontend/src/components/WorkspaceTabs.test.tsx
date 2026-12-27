// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceTabs } from './WorkspaceTabs';

afterEach(cleanup);

it('moves focus between available tools and wraps without visiting hidden tools', () => {
  const change = vi.fn();
  render(<WorkspaceTabs active="map" editing={false} onChange={change} />);
  const map = screen.getByRole('tab', { name: 'Map' });
  fireEvent.keyDown(map, { key: 'ArrowLeft' });
  expect(change).toHaveBeenCalledWith('edit');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Inspect' }));
  expect(screen.queryByRole('tab', { name: 'Results' })).toBeNull();
});
