'use client';

import type { PreferencesPatch, ReturnPace } from '@colophon/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { updateMe, type Me } from '../../lib/api';
import { applyLook } from '../../lib/appearance';
import { useState } from 'react';

function Choice<K extends Exclude<keyof PreferencesPatch, 'guideSeen'>>({
  label,
  name,
  value,
  options,
  onChoose,
}: {
  label: string;
  name: K;
  value: string;
  options: [NonNullable<PreferencesPatch[K]>, string][];
  onChoose: (value: NonNullable<PreferencesPatch[K]>) => void;
}) {
  return (
    <fieldset className="choice">
      <legend>{label}</legend>
      <div className="toggle">
        {options.map(([v, text]) => (
          <label key={v}>
            <input
              type="radio"
              name={name}
              value={v}
              checked={value === v}
              onChange={() => {
                onChoose(v);
              }}
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Saves settings: shown at once, and put back if that fails. */
function useSavePreferences(me: Me) {
  const client = useQueryClient();
  // The shared copy of `me` changes a moment after the click. Without this, React would put the
  // old choice back until then.
  const [chosen, setChosen] = useState<PreferencesPatch>({});
  const save = useMutation({
    mutationFn: (preferences: PreferencesPatch) => updateMe({ preferences }),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: ['me'] });
      const before = client.getQueryData<Me>(['me']);
      if (before) {
        const next = { ...before, preferences: { ...before.preferences, ...change } };
        client.setQueryData(['me'], next);
        applyLook(next.preferences);
      }
      return { before };
    },
    onError: (_error, _change, context) => {
      setChosen({});
      if (!context?.before) return;
      client.setQueryData(['me'], context.before);
      applyLook(context.before.preferences);
    },
  });
  return {
    error: save.error,
    preferences: { ...me.preferences, ...chosen },
    set: (change: PreferencesPatch) => {
      setChosen((before) => ({ ...before, ...change }));
      save.mutate(change);
    },
  };
}

/** Theme, text and list settings: shown at once, and put back if saving fails. */
export function ReadingChoices({ me }: { me: Me }) {
  const { error, preferences: p, set } = useSavePreferences(me);
  return (
    <div>
      <Choice
        label="Theme"
        name="theme"
        value={p.theme}
        options={[
          ['light', 'Light'],
          ['dark', 'Dark'],
          ['system', 'Same as my device'],
        ]}
        onChoose={(theme) => {
          set({ theme });
        }}
      />
      <Choice
        label="Article text size"
        name="textSize"
        value={p.textSize}
        options={[
          ['small', 'Small'],
          ['medium', 'Medium'],
          ['large', 'Large'],
          ['largest', 'Largest'],
        ]}
        onChoose={(textSize) => {
          set({ textSize });
        }}
      />
      <Choice
        label="Line width"
        name="lineWidth"
        value={p.lineWidth}
        options={[
          ['narrow', 'Narrow'],
          ['medium', 'Medium'],
          ['wide', 'Wide'],
        ]}
        onChoose={(lineWidth) => {
          set({ lineWidth });
        }}
      />
      <Choice
        label="Article font"
        name="articleFont"
        value={p.articleFont}
        options={[
          ['sans', 'Plain'],
          ['serif', 'Bookish'],
        ]}
        onChoose={(articleFont) => {
          set({ articleFont });
        }}
      />
      <Choice
        label="Article list"
        name="density"
        value={p.density}
        options={[
          ['comfortable', 'Comfortable'],
          ['compact', 'Compact'],
        ]}
        onChoose={(density) => {
          set({ density });
        }}
      />
      {error && (
        <p className="problem" role="alert">
          That wasn’t saved. {error.message}
        </p>
      )}
      <figure className="sample">
        <p className="sample-text">
          The diary runs to forty-one volumes, and the first thing you notice is how little happens
          in it. Wind from the south-west. Lamp cleaned. Gull on the rail again.
        </p>
        <figcaption>This is how articles will look.</figcaption>
      </figure>
    </div>
  );
}

const WHEN_BACK: Record<ReturnPace, string> = {
  sooner: 'After a day, then 3 days, then a week.',
  usual: 'After 3 days, then a week, then 3 weeks.',
  later: 'After a week, then 3 weeks, then 9 weeks.',
  never: 'You’ve turned this off.',
};

/** How soon saved articles come back for another look. */
export function ReturningChoice({ me }: { me: Me }) {
  const { error, preferences, set } = useSavePreferences(me);
  return (
    <div>
      <p className="muted">
        So they aren’t forgotten, saved articles come back under “Worth another look”.{' '}
        {WHEN_BACK[preferences.returning]}
      </p>
      <Choice
        label="Bring them back"
        name="returning"
        value={preferences.returning}
        options={[
          ['sooner', 'Sooner'],
          ['usual', 'Usual'],
          ['later', 'Later'],
          ['never', 'Never'],
        ]}
        onChoose={(returning) => {
          set({ returning });
        }}
      />
      {error && (
        <p className="problem" role="alert">
          That wasn’t saved. {error.message}
        </p>
      )}
    </div>
  );
}
