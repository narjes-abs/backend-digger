import { BrandBar, ChatBlock, ClosingBlock, DevBlock, HeroBlock, IntroPage, TileBlock, TrustBlock } from './parts'

/** Public landing page, the homepage (/) for signed-out visitors: one long page, hero first, then text and visual blocks that alternate sides. */
export default function IntroRoute() {
  return (
    <IntroPage>
      <BrandBar />
      <HeroBlock />
      <TileBlock />
      <ChatBlock />
      <TrustBlock flip />
      <DevBlock />
      <ClosingBlock />
    </IntroPage>
  )
}
