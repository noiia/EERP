// Package project is the Project app: projects, stages, tasks and subtasks,
// dependencies, milestones and timesheets, all on the generic CRUD surface.
// Members-only projects are enforced by row scopes (scope.go, ADR-038); the
// computed figures are stored and kept by Postgres triggers (migrate.go).
package project

import (
	"core/internal/module"
	"core/internal/settings"
	"core/orm"
)

func init() {
	module.RegisterGoModule(&projectModule{})
}

type projectModule struct{}

func (m *projectModule) Name() string { return "project" }

func (m *projectModule) Register() error {
	p := currentPermissions
	for _, err := range []error{
		settings.RegisterGraphPreset("project_task", taskGraphPreset),
		settings.RegisterGraphPreset("project_risk", riskGraphPreset),
		orm.Register[Project](orm.WithTableName("project"), orm.WithRowScope(ProjectScope(p)),
			orm.WithReadOnlyFields("task_count", "planned_hours", "spent_hours")),
		orm.Register[ProjectMember](orm.WithTableName("project_member"), orm.WithRowScope(ChildScope(p))),
		orm.Register[ProjectStage](orm.WithTableName("project_stage"), orm.WithRowScope(StageScope(p))),
		orm.Register[ProjectTask](orm.WithTableName("project_task"), orm.WithRowScope(TaskScope(p)),
			orm.WithReadOnlyFields("spent_hours", "subtask_hours", "subtask_count", "subtask_done_count", "blocked", "closed", "closed_at")),
		orm.Register[ProjectTaskUser](orm.WithTableName("project_task_user"), orm.WithRowScope(TaskChildScope(p))),
		orm.Register[ProjectTag](orm.WithTableName("project_tag")),
		orm.Register[ProjectTaskTag](orm.WithTableName("project_task_tag"), orm.WithRowScope(TaskChildScope(p))),
		orm.Register[ProjectColor](orm.WithTableName("project_color")),
		orm.Register[ProjectTaskColor](orm.WithTableName("project_task_color"), orm.WithRowScope(TaskChildScope(p))),
		orm.Register[ProjectTaskDependency](orm.WithTableName("project_task_dependency"), orm.WithRowScope(DependencyScope(p))),
		orm.Register[ProjectMilestone](orm.WithTableName("project_milestone"), orm.WithRowScope(ChildScope(p)),
			orm.WithReadOnlyFields("task_count", "task_done_count")),
		orm.Register[ProjectTimesheet](orm.WithTableName("project_timesheet"), orm.WithRowScope(TaskChildScope(p))),
		orm.Register[ProjectObsBox](orm.WithTableName("project_obs_box"), orm.WithRowScope(ChildScope(p))),
		orm.Register[ProjectRisk](orm.WithTableName("project_risk"), orm.WithRowScope(ChildScope(p)),
			orm.WithReadOnlyFields("severity_computed", "severity_note")),
		orm.Register[ProjectRiskTask](orm.WithTableName("project_risk_task"), orm.WithRowScope(RiskLinkScope(p))),
		orm.Register[ProjectRiskCategory](orm.WithTableName("project_risk_category")),
		// Trigger-maintained history (ADR-041): off the HTTP surface entirely,
		// migrated like every registered table.
		orm.Register[ProjectTaskStage](orm.WithTableName("project_task_stage"), orm.WithExcluded()),
		orm.Register[ProjectRiskHistory](orm.WithTableName("project_risk_history"), orm.WithExcluded()),
		orm.Register[ProjectBaseline](orm.WithTableName("project_baseline"), orm.WithRowScope(ChildScope(p))),
		orm.Register[ProjectBaselineTask](orm.WithTableName("project_baseline_task"), orm.WithRowScope(ChildScope(p))),
		orm.Register[ProjectTaskRaci](orm.WithTableName("project_task_raci"), orm.WithRowScope(TaskChildScope(p))),
		orm.Register[ProjectCapacity](orm.WithTableName("project_capacity")),
		orm.Register[ProjectZone](orm.WithTableName("project_zone"), orm.WithRowScope(ChildScope(p))),
		orm.Register[ProjectPbsItem](orm.WithTableName("project_pbs_item"), orm.WithRowScope(ChildScope(p)),
			orm.WithReadOnlyFields("task_count", "done_count")),
	} {
		if err != nil {
			return err
		}
	}
	return nil
}
