import type { Household } from '../application/state.ts';

/** オーナーになると、できるようになることと、引き受けること。譲り受けるときも、引き継ぐときも同じ */
export function OwnerDuties({ household }: { household: Household }) {
  return (
    <>
      <h2 className="subheading">オーナーになると</h2>
      <ul className="points">
        <li>人を招く・外す、できることを変える、保管庫をなくすことができます</li>
        <li>抜けた人が入れたものは、あなたの容量に数えます</li>
        <li>抜けるときは、先にだれかに譲ります</li>
        {household.agentAccess && (
          <li>
            エージェントには、
            {household.agentPeople ? '種類「人」も含めて' : '種類「人」を除いて'}
            使わせています。あなたのエージェントも使えるようになります。設定は、あとから変えられます
          </li>
        )}
      </ul>
    </>
  );
}
