'use client';

import type { CatalogResponse } from '@colophon/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RotateCw } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { refreshAll } from './data';
import { Icon } from './parts';

/** Above the Explore list: which topic, and a fresh look. */
export function ExploreTools({
  topic,
  onTopic,
  onRefresh,
}: {
  topic: string;
  onTopic: (topic: string) => void;
  onRefresh: () => void;
}) {
  const catalog = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<CatalogResponse>('GET', '/api/catalog'),
  });
  const topics = [...(catalog.data?.topics ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="list-tools explore-tools">
      <p className="muted">New articles from websites you don’t follow yet.</p>
      <label>
        <span className="sr">Topic</span>
        <select
          value={topic}
          onChange={(e) => {
            onTopic(e.target.value);
          }}
        >
          <option value="">All topics</option>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      <button className="quiet push" onClick={onRefresh}>
        <Icon of={RotateCw} /> Show new ones
      </button>
    </div>
  );
}

/** In an article met while exploring: get everything from its website from now on. */
export function FollowSite({
  site,
  name,
  onFollowed,
}: {
  site: string;
  name: string;
  onFollowed: (words: string) => void;
}) {
  const client = useQueryClient();
  const follow = useMutation({
    mutationFn: () =>
      api('POST', '/api/catalog/follow', { sites: [site], folder: { kind: 'topics' } }),
    onSuccess: async () => {
      // The Explore list stays as it is: the reader is in the middle of it.
      await Promise.all(
        ['library', 'counts', 'catalog', 'entry'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      );
      onFollowed(`Following ${name}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'conflict') void refreshAll(client);
    },
  });
  return (
    <>
      <button
        className="secondary follow-site"
        aria-disabled={follow.isPending}
        onClick={() => {
          if (!follow.isPending) follow.mutate();
        }}
      >
        <Icon of={Plus} /> {follow.isPending ? 'Following…' : `Follow ${name}`}
      </button>
      {follow.isError && (
        <span className="problem" role="alert">
          {follow.error.message}
        </span>
      )}
    </>
  );
}
