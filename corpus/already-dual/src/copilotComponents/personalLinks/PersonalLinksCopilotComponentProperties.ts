import { z } from 'zod/v3';
import zodToJsonSchema from 'zod-to-json-schema';

const propertiesSchema = z.object({});

export type IPersonalLinksCopilotComponentProperties = z.infer<typeof propertiesSchema>;

export default zodToJsonSchema(propertiesSchema);
