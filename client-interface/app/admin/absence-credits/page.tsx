'use client';

import { useState } from 'react';
import { AdminAbsenceActivity } from '@/components/absence/AdminAbsenceActivity';
import { AdminAbsenceLimits } from '@/components/absence/AdminAbsenceLimits';
import { AdminAbsencePeople } from '@/components/absence/AdminAbsencePeople';
import { PageHeader, TabBar } from '@/components/admin/ui';
import { useOrganization } from '@/lib/context/OrganizationContext';

const TABS = [{ id: 'people', label: 'People' }, { id: 'limits', label: 'Limits' }, { id: 'activity', label: 'Activity' }];

export default function AdminAbsenceCreditsPage() {
  const [tab, setTab] = useState('people');
  const { overview } = useOrganization();
  return (
    <div>
      <PageHeader title="Absence credits" subtitle="Missed weekly reviews, free credits and fines in every clan that uses them." />
      <TabBar className="mb-6" tabs={TABS} activeTab={tab} onChange={setTab} />
      {tab === 'people' && <AdminAbsencePeople />}
      {tab === 'limits' && <AdminAbsenceLimits canEdit={overview?.canManageOrganization === true} />}
      {tab === 'activity' && <AdminAbsenceActivity />}
    </div>
  );
}
