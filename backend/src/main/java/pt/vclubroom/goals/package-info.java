/** Club goals (E36): milestones, checklists and (from S02) challenges that clubs track together. */
@ApplicationModule(displayName = "Goals", allowedDependencies = {"shared", "identity::api", "identity::events", "membership::api", "membership::events", "club::api", "space::api"})
package pt.vclubroom.goals;
import org.springframework.modulith.ApplicationModule;
