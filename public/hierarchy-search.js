const normalized = value => String(value ?? '').toLocaleLowerCase().trim();

export function buildHierarchySearchIndex(themes = []) {
  return themes.flatMap(theme => theme.patents.map(group => {
    const patent = group.patent || {};
    const related = (group.items || []).flatMap(item => [item.title, item.company, item.evidence?.title, item.evidence?.company]);
    const companies = (group.companies || []).map(company => company.name);
    return {
      theme: theme.name,
      projectId: group.projectId,
      patentNumber: patent.patentNumber || '',
      title: patent.title || '',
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
