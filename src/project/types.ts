import type { Slide, SlideTheme } from '../types/slides'

export interface ProjectDeck {
  title?: string
  width: number
  height: number
  theme?: Partial<SlideTheme>
  slides: Slide[]
}
