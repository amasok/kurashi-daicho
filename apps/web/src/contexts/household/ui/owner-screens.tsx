// オーナーが替わることの画面。あまり開かないので、1 つの塊にまとめて、後から読む (docs/design.md の「後から読む画面」)
import type { Handover, Household, Member, Successor } from '../application/state.ts';
import { HandOverScreen, TakeOverScreen } from './handover.tsx';
import type { ScreenProps } from './household-screens.tsx';
import { SuccessorScreen, TakeoverScreen } from './takeover.tsx';

export interface OwnerScreensProps extends ScreenProps {
  readonly household: Household;
  readonly view:
    /** オーナーが、`member` に譲る */
    | { readonly screen: 'hand-over'; readonly member: Member }
    /** 譲り受けてほしいと頼まれた */
    | { readonly screen: 'take-over'; readonly handover: Handover }
    /** オーナーが、あとを頼む人を選ぶ */
    | { readonly screen: 'successor' }
    /** あとを頼まれた人が、引き継ぐ */
    | { readonly screen: 'takeover'; readonly successor: Successor };
  /** 新しく選ぶことと、申し出ることができるか */
  readonly enabled: boolean;
  readonly showsAgents: boolean;
  /** 譲る頼みが終わった */
  readonly onEnded: () => void;
}

export function OwnerScreens({ view, enabled, showsAgents, onEnded, ...props }: OwnerScreensProps) {
  switch (view.screen) {
    case 'hand-over':
      return (
        <HandOverScreen
          {...props}
          key={view.member.accountId}
          member={view.member}
          onEnded={onEnded}
        />
      );
    case 'take-over':
      return (
        <TakeOverScreen
          {...props}
          key={view.handover.id}
          handover={view.handover}
          onEnded={onEnded}
        />
      );
    case 'successor':
      return <SuccessorScreen {...props} key={props.household.id} enabled={enabled} />;
    case 'takeover':
      return (
        <TakeoverScreen
          {...props}
          key={props.household.id}
          successor={view.successor}
          enabled={enabled}
          showsAgents={showsAgents}
        />
      );
  }
}
