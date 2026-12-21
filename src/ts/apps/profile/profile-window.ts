import { BaseWindow, type WindowConfig } from '../../windows/base-window.js';
import { createElement, h, type VNode } from '../../core/vdom.js';
import {
    focusOrCreateWindowByType,
    showAndRegisterWindow,
} from '../../framework/controls/window-lifecycle.js';

export type ProfileSectionId =
    'profile' | 'experience' | 'education' | 'skills' | 'projects' | 'contact';

type ProfileWindowOptions = Partial<WindowConfig> & {
    initialSection?: ProfileSectionId;
};

const SECTION_FALLBACK_LABELS: Record<ProfileSectionId, string> = {
    profile: 'Profil',
    experience: 'Berufserfahrung',
    education: 'Ausbildung & Weiterbildung',
    skills: 'Fachkenntnisse',
    projects: 'Projekte',
    contact: 'Kontakt',
};

const SIDEBAR_GROUPS: {
    id: string;
    titleKey: string;
    titleFallback: string;
    sections: ProfileSectionId[];
}[] = [
    {
        id: 'person',
        titleKey: 'profilePage.groups.person',
        titleFallback: 'Person',
        sections: ['profile'],
    },
    {
        id: 'career',
        titleKey: 'profilePage.groups.career',
        titleFallback: 'Werdegang',
        sections: ['experience', 'education'],
    },
    {
        id: 'skills',
        titleKey: 'profilePage.groups.skills',
        titleFallback: 'Kompetenzen',
        sections: ['skills', 'projects'],
    },
    {
        id: 'contact',
        titleKey: 'profilePage.groups.contact',
        titleFallback: 'Kontakt',
        sections: ['contact'],
    },
];

function text(
    tag: string,
    key: string,
    fallback: string,
    props: Record<string, unknown> = {}
): VNode {
    return h(tag, { ...props, 'data-i18n': key }, fallback);
}

function listItems(prefix: string, items: string[]): VNode[] {
    return items.map((item, index) => h('li', { 'data-i18n': `${prefix}.task${index + 1}` }, item));
}

function fact(
    labelKey: string,
    labelFallback: string,
    valueKey: string,
    valueFallback: string
): VNode {
    return h(
        'div',
        { className: 'profile-fact' },
        text('dt', labelKey, labelFallback),
        text('dd', valueKey, valueFallback)
    );
}

function buildProfileContent(
    activeSection: ProfileSectionId,
    onSelectSection: (section: ProfileSectionId) => void,
    onNavigateBack: () => void
): VNode {
    const sidebarGroups = SIDEBAR_GROUPS.map(group =>
        h(
            'div',
            {
                className: 'profile-sidebar-group',
                role: 'group',
                'aria-labelledby': `profile-sidebar-group-${group.id}`,
            },
            text('div', group.titleKey, group.titleFallback, {
                className: 'profile-sidebar-group-title',
                id: `profile-sidebar-group-${group.id}`,
            }),
            ...group.sections.map(section =>
                h(
                    'button',
                    {
                        type: 'button',
                        className: 'profile-sidebar-item',
                        role: 'tab',
                        id: `profile-tab-${section}`,
                        'data-profile-tab': section,
                        'aria-controls': `profile-panel-${section}`,
                        'aria-selected': section === activeSection ? 'true' : 'false',
                        tabIndex: section === activeSection ? 0 : -1,
                        'data-i18n': `profilePage.tabs.${section}`,
                        onclick: () => onSelectSection(section),
                    },
                    SECTION_FALLBACK_LABELS[section]
                )
            )
        )
    );

    const profilePanel = h(
        'section',
        {
            id: 'profile-panel-profile',
            className: 'profile-panel',
            role: 'tabpanel',
            'aria-labelledby': 'profile-tab-profile',
            'data-profile-panel': 'profile',
            hidden: activeSection !== 'profile',
        },
        h(
            'div',
            { className: 'profile-section-heading' },
            text('h2', 'profilePage.title', 'Profil & Werdegang'),
            text('p', 'profilePage.intro', 'Softwareentwickler – .NET / Backend / Cloud', {
                className: 'profile-intro',
            })
        ),
        text(
            'p',
            'profilePage.pitch',
            'Softwareentwickler mit 4+ Jahren Berufserfahrung in der Entwicklung und Modernisierung von .NET-Anwendungen. Schwerpunkte: C#, WPF, SQL Server und Azure Functions; Erfahrung mit Legacy-Migration (Perl → Azure), Dokumentenmanagement und Fehleranalyse in fremdem Code. Ziel: Backend- und Cloud-Entwicklung mit modernem .NET.',
            { className: 'profile-pitch' }
        ),
        h(
            'dl',
            { className: 'profile-facts-grid' },
            fact(
                'profilePage.profile.roleLabel',
                'Rolle',
                'profilePage.profile.roleValue',
                'Softwareentwickler – .NET / Backend / Cloud'
            ),
            fact(
                'profilePage.profile.locationLabel',
                'Wohnort',
                'profilePage.profile.locationValue',
                'Goch, Deutschland'
            ),
            fact(
                'profilePage.profile.statusLabel',
                'Aktuell',
                'profilePage.profile.statusValue',
                'IBB-Weiterbildung „Grundlagen der Softwareentwicklung“ (seit September 2026)'
            ),
            fact(
                'profilePage.profile.focusLabel',
                'Fokus',
                'profilePage.profile.focusValue',
                'Backend- und Cloud-Entwicklung mit modernem .NET'
            )
        )
    );

    const experiencePanel = h(
        'section',
        {
            id: 'profile-panel-experience',
            className: 'profile-panel',
            role: 'tabpanel',
            'aria-labelledby': 'profile-tab-experience',
            'data-profile-panel': 'experience',
            hidden: activeSection !== 'experience',
        },
        text('h2', 'profilePage.experience.heading', 'Berufserfahrung'),
        h(
            'article',
            { className: 'profile-card' },
            h(
                'div',
                { className: 'profile-card-head' },
                text('h3', 'profilePage.experience.role1', 'Softwareentwickler (C#/.NET)'),
                text('span', 'profilePage.experience.dates1', 'Juni 2022 bis September 2026', {
                    className: 'profile-date',
                })
            ),
            text(
                'p',
                'profilePage.experience.employer',
                'WinWorker GmbH, Goch – Softwareunternehmen',
                { className: 'profile-org' }
            ),
            h(
                'ul',
                { className: 'profile-list' },
                ...listItems('profilePage.experience.tasks1', [
                    'Portierung von Perl-Skripten nach Microsoft Azure Functions: Legacy-Prozesse in serverlose Azure-Ausführung überführt',
                    'Entwicklung einer Funktion zur Bereinigung von Altdaten',
                    'Modernisierung des Einstellungsdialogs und Erweiterung des Dokumentenmanagements',
                    'Wartung und Weiterentwicklung des Upload-Tools für Kundenreleases',
                    'Analyse und Behebung von Fehlern in eigenen und fremden Programmteilen',
                    'Prüfung der Word-Add-in-Schnittstelle auf 64-Bit-Kompatibilität',
                ])
            )
        ),
        h(
            'article',
            { className: 'profile-card' },
            h(
                'div',
                { className: 'profile-card-head' },
                text(
                    'h3',
                    'profilePage.experience.role2',
                    'Auszubildender – Fachinformatiker für Anwendungsentwicklung'
                ),
                text('span', 'profilePage.experience.dates2', 'Februar 2019 bis Juni 2022', {
                    className: 'profile-date',
                })
            ),
            text(
                'p',
                'profilePage.experience.employer',
                'WinWorker GmbH, Goch – Softwareunternehmen',
                {
                    className: 'profile-org',
                }
            ),
            h(
                'ul',
                { className: 'profile-list' },
                ...listItems('profilePage.experience.tasks2', [
                    'Implementierung eines geführten Datenimports für Stammdaten im Onboarding',
                    'Implementierung eines Programms zur automatischen Installation des Microsoft SQL Servers',
                ])
            )
        )
    );

    const educationPanel = h(
        'section',
        {
            id: 'profile-panel-education',
            className: 'profile-panel',
            role: 'tabpanel',
            'aria-labelledby': 'profile-tab-education',
            'data-profile-panel': 'education',
            hidden: activeSection !== 'education',
        },
        text('h2', 'profilePage.education.heading', 'Ausbildung & Weiterbildung'),
        h(
            'article',
            { className: 'profile-card' },
            text('h3', 'profilePage.education.trainingTitle', 'Weiterbildung'),
            text(
                'p',
                'profilePage.education.trainingCourse',
                'Grundlagen der Softwareentwicklung',
                { className: 'profile-course' }
            ),
            h(
                'div',
                { className: 'profile-card-head' },
                text('span', 'profilePage.education.trainingProvider', 'IBB'),
                text('span', 'profilePage.education.trainingDates', 'seit September 2026', {
                    className: 'profile-date',
                })
            ),
            text(
                'p',
                'profilePage.education.trainingFocus',
                'Schwerpunkte: HTML, CSS, SQL und PHP',
                {
                    className: 'profile-org',
                }
            )
        ),
        h(
            'article',
            { className: 'profile-card' },
            text(
                'h3',
                'profilePage.education.vocationalTitle',
                'Fachinformatiker für Anwendungsentwicklung (Ausbildung)'
            ),
            text(
                'p',
                'profilePage.education.vocationalMeta',
                'WinWorker GmbH, Goch · Februar 2019 bis Juni 2022',
                { className: 'profile-org' }
            )
        ),
        h(
            'article',
            { className: 'profile-card' },
            text('h3', 'profilePage.education.school1Title', 'Fachhochschulreife (voll)'),
            text(
                'p',
                'profilePage.education.school1Meta',
                'Berufskolleg für Technik Moers · August 2019 bis Juni 2022',
                { className: 'profile-org' }
            )
        ),
        h(
            'article',
            { className: 'profile-card' },
            text(
                'h3',
                'profilePage.education.school2Title',
                'Fachhochschulreife (theoretischer Teil)'
            ),
            text(
                'p',
                'profilePage.education.school2Meta',
                'Städtisches Willibrord Gymnasium Emmerich am Rhein · 2009 bis 2018',
                { className: 'profile-org' }
            )
        )
    );

    const skillsPanel = h(
        'section',
        {
            id: 'profile-panel-skills',
            className: 'profile-panel',
            role: 'tabpanel',
            'aria-labelledby': 'profile-tab-skills',
            'data-profile-panel': 'skills',
            hidden: activeSection !== 'skills',
        },
        text('h2', 'profilePage.skills.heading', 'Fachkenntnisse'),
        h(
            'dl',
            { className: 'profile-skill-list' },
            fact(
                'profilePage.skills.languagesLabel',
                'Sprachen/Frameworks',
                'profilePage.skills.languagesValue',
                'C#, .NET, .NET Framework, WPF, Windows Forms'
            ),
            fact(
                'profilePage.skills.dbLabel',
                'Datenbanken',
                'profilePage.skills.dbValue',
                'Microsoft SQL Server'
            ),
            fact(
                'profilePage.skills.cloudLabel',
                'Cloud',
                'profilePage.skills.cloudValue',
                'Microsoft Azure, Azure Functions'
            ),
            fact(
                'profilePage.skills.toolsLabel',
                'Tools',
                'profilePage.skills.toolsValue',
                'Git, SVN, Visual Studio, GitHub Copilot'
            ),
            fact(
                'profilePage.skills.methodsLabel',
                'Arbeitsweise',
                'profilePage.skills.methodsValue',
                'Agile Entwicklung, strukturierte Fehleranalyse, Legacy-Modernisierung'
            ),
            fact(
                'profilePage.skills.spokenLabel',
                'Sprachkenntnisse',
                'profilePage.skills.spokenValue',
                'Deutsch (Muttersprache), Englisch (kommunikationssicher)'
            )
        ),
        h(
            'div',
            { className: 'profile-card profile-soft-skills' },
            text('h3', 'profilePage.skills.softLabel', 'Soft Skills'),
            h(
                'ul',
                { className: 'profile-list' },
                text(
                    'li',
                    'profilePage.skills.soft1',
                    'Strukturierte Analyse und Fehlerbehebung, auch in fremden Codebasen'
                ),
                text(
                    'li',
                    'profilePage.skills.soft2',
                    'Eigenständige Planung und Durchführung von Aufgaben'
                ),
                text(
                    'li',
                    'profilePage.skills.soft3',
                    'Konstruktive, wertschätzende Zusammenarbeit in heterogenen Teams'
                )
            )
        )
    );

    const projectsPanel = h(
        'section',
        {
            id: 'profile-panel-projects',
            className: 'profile-panel',
            role: 'tabpanel',
            'aria-labelledby': 'profile-tab-projects',
            'data-profile-panel': 'projects',
            hidden: activeSection !== 'projects',
        },
        text('h2', 'profilePage.projects.heading', 'Projekte'),
        h(
            'article',
            { className: 'profile-card profile-project-card' },
            h(
                'div',
                { className: 'profile-card-head' },
                text('h3', 'profilePage.projects.projectTitle', 'Marormur/Website'),
                h(
                    'a',
                    {
                        className: 'profile-external-link',
                        href: 'https://github.com/Marormur/Website',
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        'data-i18n': 'profilePage.projects.projectLink',
                    },
                    'github.com/Marormur/Website'
                )
            ),
            text(
                'p',
                'profilePage.projects.projectDescription',
                'Öffentliches Open-Source-Projekt mit TypeScript-Frontend, interaktiver Terminal-Komponente und automatisierten Deployments.'
            )
        )
    );

    const contactPanel = h(
        'section',
        {
            id: 'profile-panel-contact',
            className: 'profile-panel',
            role: 'tabpanel',
            'aria-labelledby': 'profile-tab-contact',
            'data-profile-panel': 'contact',
            hidden: activeSection !== 'contact',
        },
        text('h2', 'profilePage.contact.heading', 'Kontakt'),
        h(
            'div',
            { className: 'profile-contact-grid' },
            h(
                'a',
                {
                    className: 'profile-contact-card',
                    href: 'mailto:mail@marvintemmen.de',
                },
                text('span', 'profilePage.contact.emailLabel', 'E-Mail', {
                    className: 'profile-contact-label',
                }),
                h('strong', {}, 'mail@marvintemmen.de')
            ),
            h(
                'a',
                {
                    className: 'profile-contact-card',
                    href: 'https://github.com/Marormur',
                    target: '_blank',
                    rel: 'noopener noreferrer',
                },
                text('span', 'profilePage.contact.githubLabel', 'GitHub', {
                    className: 'profile-contact-label',
                }),
                h('strong', {}, 'github.com/Marormur')
            ),
            h(
                'a',
                {
                    className: 'profile-contact-card',
                    href: 'https://www.linkedin.com/in/marvin-temmen-788537216',
                    target: '_blank',
                    rel: 'noopener noreferrer',
                },
                text('span', 'profilePage.contact.linkedinLabel', 'LinkedIn', {
                    className: 'profile-contact-label',
                }),
                h('strong', {}, 'linkedin.com/in/marvin-temmen-788537216')
            ),
            h(
                'a',
                {
                    className: 'profile-contact-card',
                    href: 'https://marvintemmen.de/',
                    target: '_blank',
                    rel: 'noopener noreferrer',
                },
                text('span', 'profilePage.contact.websiteLabel', 'Website', {
                    className: 'profile-contact-label',
                }),
                h('strong', {}, 'marvintemmen.de')
            )
        )
    );

    return h(
        'div',
        {
            className: 'profile-app',
            'data-profile-layout': 'default',
            'data-profile-mobile-view': 'menu',
        },
        h(
            'header',
            { className: 'profile-mobile-topbar' },
            h(
                'button',
                {
                    type: 'button',
                    className: 'profile-mobile-back',
                    'aria-label': 'Zurück',
                    'data-i18n-aria-label': 'common.back',
                    title: 'Zurück',
                    'data-i18n-title': 'common.back',
                    onclick: onNavigateBack,
                },
                '‹'
            ),
            text('h1', 'profilePage.label', 'Profil', { className: 'profile-mobile-title' })
        ),
        h(
            'nav',
            {
                className: 'profile-sidebar',
                role: 'tablist',
                'aria-orientation': 'vertical',
                'aria-label': 'Profilbereiche',
                'data-i18n-aria-label': 'profilePage.sidebarAria',
            },
            h(
                'div',
                { className: 'profile-mobile-profile-card' },
                h('img', {
                    src: './src/ts/apps/about/profil.jpg',
                    alt: 'Marvin Temmen',
                    className: 'profile-mobile-profile-avatar',
                }),
                h(
                    'div',
                    { className: 'profile-mobile-profile-copy' },
                    h('strong', {}, 'Marvin Temmen'),
                    text(
                        'span',
                        'profilePage.intro',
                        'Softwareentwickler – .NET / Backend / Cloud',
                        { className: 'profile-mobile-profile-subline' }
                    )
                )
            ),
            ...sidebarGroups
        ),
        h(
            'div',
            { className: 'profile-main' },
            h(
                'header',
                { className: 'profile-app-header' },
                text('h1', 'profilePage.label', 'Profil', { className: 'profile-app-title' }),
                text('p', 'profilePage.about.tagline', 'Profil und Werdegang von Marvin Temmen.', {
                    className: 'profile-app-subtitle',
                })
            ),
            h(
                'div',
                { className: 'profile-panels' },
                profilePanel,
                experiencePanel,
                educationPanel,
                skillsPanel,
                projectsPanel,
                contactPanel
            )
        )
    );
}

export class ProfileWindow extends BaseWindow {
    private activeSection: ProfileSectionId;
    private mobileView: 'menu' | 'detail';
    private readonly responsiveSyncListener = (): void => this.syncResponsiveLayout();

    constructor(config?: ProfileWindowOptions) {
        const { initialSection, ...windowConfig } = config || {};
        super({
            type: 'profile',
            title: 'Profil',
            position: { x: 170, y: 80, width: 820, height: 660 },
            ...windowConfig,
            resizable: true,
        });
        this.activeSection = initialSection || 'profile';
        const startsInMobileMode =
            document.documentElement.getAttribute('data-ui-mode') === 'mobile';
        this.mobileView = startsInMobileMode && !initialSection ? 'menu' : 'detail';
    }

    private isCompactMobileLayout(): boolean {
        if (document.documentElement.getAttribute('data-ui-mode') === 'mobile') return true;
        // Before insertion the DOM rect is 0; fall back to the configured width.
        const measuredWidth = this.element?.getBoundingClientRect().width ?? 0;
        const width =
            measuredWidth > 0 ? measuredWidth : (this.position?.width ?? window.innerWidth);
        return width <= 640;
    }

    private syncResponsiveLayout(): void {
        const app = this.element?.querySelector<HTMLElement>('.profile-app');
        if (!app) return;
        const compact = this.isCompactMobileLayout();
        app.dataset.profileLayout = compact ? 'compact-mobile' : 'default';
        app.dataset.profileMobileView = compact ? this.mobileView : 'detail';
    }

    private showMobileMenu(): void {
        this.mobileView = 'menu';
        this.syncResponsiveLayout();
    }

    setSection(section: ProfileSectionId, options: { openDetail?: boolean } = {}): void {
        this.activeSection = section;
        const root = this.element;
        if (!root) return;

        const tabs = root.querySelectorAll<HTMLButtonElement>('[data-profile-tab]');
        tabs.forEach(tab => {
            const isActive = tab.dataset.profileTab === section;
            tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
            tab.tabIndex = isActive ? 0 : -1;
        });

        const panels = root.querySelectorAll<HTMLElement>('[data-profile-panel]');
        panels.forEach(panel => {
            panel.hidden = panel.dataset.profilePanel !== section;
        });

        if (options.openDetail !== false) {
            this.mobileView = 'detail';
        }
        this.syncResponsiveLayout();
    }

    createDOM(): HTMLElement {
        const modal = super.createDOM();

        modal.classList.add('profile-window-shell');
        modal.style.minWidth = '560px';
        modal.style.minHeight = '420px';

        const tabBar = modal.querySelector<HTMLElement>(`#${this.id}-tabs`);
        tabBar?.classList.add('hidden');
        if (tabBar) {
            tabBar.style.display = 'none';
        }

        if (this.contentElement) {
            this.contentElement.className = 'profile-window-content flex-1 overflow-hidden';
            const content = createElement(
                buildProfileContent(
                    this.activeSection,
                    section => this.setSection(section),
                    () => this.showMobileMenu()
                )
            );
            this.contentElement.replaceChildren(content);
            const appI18n = (
                window as Window & {
                    appI18n?: { applyTranslations?: (container?: HTMLElement) => void };
                }
            ).appI18n;
            appI18n?.applyTranslations?.(this.contentElement);
            this.setSection(this.activeSection, { openDetail: false });
            window.addEventListener('resize', this.responsiveSyncListener);
            window.addEventListener('uiModeEffectiveChange', this.responsiveSyncListener);
            this.syncResponsiveLayout();
        }

        return modal;
    }

    destroy(): void {
        window.removeEventListener('resize', this.responsiveSyncListener);
        window.removeEventListener('uiModeEffectiveChange', this.responsiveSyncListener);
        super.destroy();
    }

    static create(config?: ProfileWindowOptions): ProfileWindow {
        const instance = new ProfileWindow(config);
        return showAndRegisterWindow(instance);
    }

    static focusOrCreate(config?: ProfileWindowOptions): ProfileWindow {
        return focusOrCreateWindowByType<ProfileWindow>({
            type: 'profile',
            create: () => ProfileWindow.create(config),
            prepareExisting: existing => {
                if (config?.initialSection) {
                    existing.setSection(config.initialSection);
                }
            },
        });
    }
}

declare global {
    interface Window {
        ProfileWindow?: typeof ProfileWindow;
    }
}

window.ProfileWindow = ProfileWindow;
