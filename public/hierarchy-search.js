const normalized = value => String(value ?? '').toLocaleLowerCase().trim();
const number = value => Math.max(0, Number(value) || 0);

function assignmentCounts(projectId, pendingByProject) {
  const counts = pendingByProject instanceof Map ? pendingByProject.get(projectId) : pendingByProject?.[projectId];
  return { pendingHigh: number(counts?.pendingHigh), pendingMedium: number(counts?.pendingMedium), reviewOwner: String(counts?.reviewOwner || '') };
}

export function buildHierarchySearchIndex(themes = [], pendingByProject = {}) {
  return themes.flatMap(theme => theme.patents.map(group => {
    const patent = group.patent || {}, counts = assignmentCounts(group.projectId, pendingByProject);
    const related = (group.items || []).flatMap(item => [item.title, item.company, item.evidence?.title, item.evidence?.company]);
    const companies = (group.companies || []).map(company => company.name);
    return {
      theme: theme.name,
      projectId: group.projectId,
      patentNumber: patent.patentNumber || '',
      title: patent.title || '',
      ...counts,
      searchText: normalized([theme.name, patent.patentNumber, patent.title, patent.reviewOwner, ...companies, ...related].join(' '))
    };
  }));
}

export function findHierarchySearchResults(rows, query, limit = 30) {
  const terms = normalized(query).split(/\s+/u).filter(Boolean);
  if (!terms.length) return { results: [], total: 0 };
  const matching = rows.filter(row => terms.every(term => row.searchText.includes(term)));
  return { results: matching.slice(0, limit), total: matching.length };
}
