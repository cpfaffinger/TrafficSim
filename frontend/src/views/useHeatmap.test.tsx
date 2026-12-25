// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { decodeLaneCells } from '../metrics/laneCells';
import { buildBlob } from '../metrics/testBlob';
import { editorNetwork } from '../test/editorNetwork';
import { useHeatmap } from './useHeatmap';

describe('useHeatmap', () => {
  it('ends the A/B comparison when another network is shown', () => {
    const sceneRef = { current: null };
    const cells = decodeLaneCells(buildBlob({ cells: 3, buckets: 2, first: 0 }));
    const hook = renderHook(({ pkg }) => useHeatmap(sceneRef, pkg), { initialProps: { pkg: editorNetwork() } });
    act(() => hook.result.current.setDiff({ a: cells, b: cells, label: 'B vs A' }));
    expect(hook.result.current.diff?.label).toBe('B vs A');
    hook.rerender({ pkg: editorNetwork() });
    expect(hook.result.current.diff).toBeNull();
  });
});
