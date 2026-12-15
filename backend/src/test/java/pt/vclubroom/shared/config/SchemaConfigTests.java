package pt.vclubroom.shared.config;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfoService;
import org.junit.jupiter.api.Test;

/** #1604: with app.schema.migrate=false, Java checks the schema the migrate image made, and never migrates it. */
class SchemaConfigTests {

    @Test
    void javaOnlyValidatesWhenTheMigrateImageMigrates() {
        Flyway flyway = mock(Flyway.class);
        when(flyway.info()).thenReturn(mock(MigrationInfoService.class));
        new SchemaConfig().validateOnly().migrate(flyway);
        verify(flyway).validate();
        verify(flyway, never()).migrate();
    }
}
