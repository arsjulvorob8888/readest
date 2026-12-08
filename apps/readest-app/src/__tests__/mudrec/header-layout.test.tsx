import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { MudrecFullscreen } from '@/mudrec/ui/MudrecFullscreen';

afterEach(() => {
  cleanup();
});

describe('кнопка «Свернуть»', () => {
  it('это подпись целиком, а не слот иконки 22px', () => {
    render(<MudrecFullscreen entries={[]} onClose={() => {}} />);
    const button = screen.getByRole('button', { name: 'Свернуть' });
    expect(button.textContent).toBe('Свернуть');
    expect(button.className).toBe('mudrec-collapse');
    expect(button.classList.contains('mudrec-icon-btn')).toBe(false);
  });
});
