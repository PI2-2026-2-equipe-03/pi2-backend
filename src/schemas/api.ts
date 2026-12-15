import { z } from 'zod'

const id = z.string().regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Informe um UUID válido',
)

export const errorSchema = z.object({
    error: z.object({ code: z.string().optional(), message: z.string() }),
})
export const data = <T extends z.ZodType>(s: T) => z.object({ data: s })
export const paginationSchema = z.object({
    total: z.number().int().nonnegative(),
    totalPages: z.number().int().nonnegative(),
    currentPage: z.number().int().positive(),
    limit: z.number().int().positive(),
})

export const paginatedData = <T extends z.ZodType>(s: T) =>
    z.object({
        data: s,
        pagination: paginationSchema,
    })

export const paginationQuerySchema = z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(10),
})

export const messageSchema = z.object({ message: z.string() })

export const replaySchema = z.object({
    id,
    courtId: id,
    downloadUrl: z.string().nullable(),
    recordingDate: z.iso.date(),
    recordingTime: z.string(),
    status: z.enum(['pendente', 'disponivel', 'excluido']),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    duration: z.number(),
    sponsors: z.array(z.object({ id, name: z.string(), imageUrl: z.string().nullable() })),
})
export const replayListItemSchema = replaySchema.extend({
    recordedAt: z.iso.datetime(),
    courtName: z.string(),
    arenaName: z.string(),
    city: z.string(),
    thumbnailUrl: z.string().nullable(),
    canDelete: z.boolean(),
})
export const replayDownloadSchema = z.object({
    id,
    downloadUrl: z.string(),
    fileName: z.string(),
    format: z.literal('MP4'),
})

export const replayCreateBodySchema = z.object({
    courtId: id,
}).strict()

export const replayDeleteBodySchema = z.object({
    reason: z.string().trim().min(3).max(500),
}).strict()

export const replayFiltersSchema = paginationQuerySchema.extend({
    courtId: id.optional(),
    city: z.string().trim().max(100).optional(),
    courtName: z.string().trim().max(100).optional(),
    date: z.iso.date().optional(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
}).strict()

const cameraStatus = z.enum(['ativa', 'inativa', 'manutencao'])
export const cameraSchema = z.object({ id, quadraId: id, identificador: z.string(), status: cameraStatus })
export const camerasQuerySchema = z.object({
    quadraId: id.optional(),
    status: cameraStatus.optional(),
}).strict()
export const cameraCreateBodySchema = z.object({
    quadraId: id,
    identificador: z.string().trim().min(1).max(100),
    status: cameraStatus.optional(),
}).strict()
export const cameraUpdateBodySchema = z.object({
    identificador: z.string().trim().min(1).max(100).optional(),
    status: cameraStatus.optional(),
}).strict().refine(
    v => Object.keys(v).length > 0,
    'Informe ao menos um campo'
)

export const agentTokenResponseSchema = z.object({
    agentId: id,
    arenaId: id,
    arenaCode: z.string(),
    token: z.string(),
    revokedAgents: z.number(),
})

export const revokeAgentTokenResponseSchema = z.object({
    arenaId: id,
    arenaCode: z.string(),
    revokedAgents: z.number(),
})

// Status do token do agente por arena: agent null = arena sem token ativo.
export const arenaAgentTokenSchema = z.object({
    id,
    codigo: z.string(),
    nome: z.string(),
    cidade: z.string(),
    agent: z.object({
        id,
        createdAt: z.string(),
        lastContactAt: z.string().nullable(),
    }).nullable(),
})

export const arenaSchema = z.object({
    id,
    codigo: z.string(),
    clienteId: id,
    nome: z.string(),
    cidade: z.string(),
    endereco: z.string(),
    fotoUrl: z.string().nullable(),
})
export const arenaParamsSchema = z.object({ id })
export const arenasQuerySchema = paginationQuerySchema.extend({
    cidade: z.string().trim().max(100).optional(),
    q: z.string().trim().max(150).optional(),
}).strict()
export const arenaCreateBodySchema = z.object({
    nome: z.string().trim().min(2).max(150),
    cidade: z.string().trim().min(2).max(100),
    endereco: z.string().trim().min(2).max(255),
    fotoUrl: z.string().trim().max(500).nullable().optional(),
    clienteId: id.optional(),
}).strict()
export const arenaUpdateBodySchema = z.object({
    nome: z.string().trim().min(2).max(150).optional(),
    cidade: z.string().trim().min(2).max(100).optional(),
    endereco: z.string().trim().min(2).max(255).optional(),
    fotoUrl: z.string().trim().max(500).nullable().optional(),
}).strict().refine(
    b => Object.keys(b).length > 0,
    'Informe ao menos um campo'
)

export const quadraSchema = z.object({
    id, arenaId: id, nome: z.string(), disponivel: z.boolean(),
    fotoUrl: z.string().nullable(),
})
export const quadrasQuerySchema = z.object({
    arenaId: id.optional(),
    disponivel: z.enum(['true', 'false']).optional(),
}).strict()
export const quadraCreateBodySchema = z.object({
    arenaId: id,
    nome: z.string().trim().min(1).max(100),
    fotoUrl: z.string().trim().max(500).nullable().optional(),
}).strict()
export const quadraUpdateBodySchema = z.object({
    nome: z.string().trim().min(1).max(100).optional(),
    disponivel: z.boolean().optional(),
    fotoUrl: z.string().trim().max(500).nullable().optional(),
}).strict().refine(v => Object.keys(v).length > 0, 'Informe ao menos um campo')

// F7-03: logs de gravação por quadra (GET /courts/:id/recording-logs). `id` é
// texto: chega como id::text do repositório e o front só o usa como chave.
export const recordingLogSchema = z.object({
    id: z.string(),
    idCamera: id.nullable(),
    idReplay: id.nullable(),
    origem: z.enum(['botoeira', 'api']),
    resultado: z.enum(['sucesso', 'falha']),
    erroMensagem: z.string().nullable(),
    criadoEm: z.iso.datetime(),
})
export const recordingLogsQuerySchema = paginationQuerySchema.extend({
    resultado: z.enum(['sucesso', 'falha']).optional(),
}).strict()

export const authUserSchema = z.object({
    id,
    name: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
    image: z.string().nullish(),
    createdAt: z.string(),
    updatedAt: z.string(),
})
export const sessionUserSchema = authUserSchema.extend({
    role: z.enum(['USER', 'MANAGER', 'ADMIN']),
})

const permissionScopeSchema = z.enum(['none', 'public', 'own', 'all'])

const permissionActionSchema = z.object({
    allowed: z.boolean(),
    scope: permissionScopeSchema,
})

export const currentUserSchema = z.object({
    id,
    userId: id,
    name: z.string(),
    email: z.string(),
    role: z.enum(['ADM', 'CLI', 'USR']),
    managerId: id.nullable(),
    arenaIds: z.array(id),
    permissions: z.object({
        arenas: z.object({
            read: permissionActionSchema,
            create: permissionActionSchema,
            update: permissionActionSchema,
            delete: permissionActionSchema,
        }),
        courts: z.object({
            read: permissionActionSchema,
            create: permissionActionSchema,
            update: permissionActionSchema,
            delete: permissionActionSchema,
        }),
        cameras: z.object({
            read: permissionActionSchema,
            create: permissionActionSchema,
            update: permissionActionSchema,
            delete: permissionActionSchema,
        }),
        sponsors: z.object({
            read: permissionActionSchema,
            create: permissionActionSchema,
            update: permissionActionSchema,
            delete: permissionActionSchema,
        }),
        replays: z.object({
            read: permissionActionSchema,
            create: permissionActionSchema,
            delete: permissionActionSchema,
        }),
        management: z.object({
            adminMetrics: permissionActionSchema,
            managerMetrics: permissionActionSchema,
            listManagers: permissionActionSchema,
            reviewManagerRequests: permissionActionSchema,
            submitManagerRequest: permissionActionSchema,
            readAgentTokens: permissionActionSchema,
            createAgentToken: permissionActionSchema,
            deleteAgentToken: permissionActionSchema,
        }),
    }),
})


export const registerBodySchema = z.object({
    name: z.string().min(2).max(150),
    email: z.email(),
    phone: z.string().describe(
        'Telefone com 10 a 15 dígitos após remover espaços, parênteses, +, pontos e hífens',
    ),
    password: z.string()
        .min(8)
        .max(72)
        .regex(/[A-Z]/, 'Deve conter letra maiúscula')
        .regex(/[a-z]/, 'Deve conter letra minúscula')
        .regex(/[0-9]/, 'Deve conter número')
        .regex(/[^A-Za-z0-9\s]/, 'Deve conter caractere especial'),
    confirmPassword: z.string().optional(),
    image: z.url().optional(),
    callbackURL: z.string().optional(),
    rememberMe: z.boolean().optional(),
}).strict()

export const loginBodySchema = z.object({
    email: z.email(),
    password: z.string().min(1).max(128),
    rememberMe: z.boolean().optional(),
    callbackURL: z.string().optional(),
}).strict()

export const loginResponseSchema = z.object({
    token: z.string(),
    expiresIn: z.number(),
    user: sessionUserSchema,
})

// valor com no máximo duas casas decimais (colunas NUMERIC(_, 2))
const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 0.000001

export const sponsorBodySchema = z.object({
    name: z.string().trim().min(2, 'Informe o nome do patrocinador').max(150),
    imageUrl: z.string().max(500).refine(
        value => /^\/uploads\/[A-Za-z0-9/_.-]+$/.test(value)
            || z.url({ protocol: /^https?$/ }).safeParse(value).success,
        'Informe uma URL HTTP(S) ou caminho /uploads/ válido',
    ),
    duration: z.number().int().positive().max(30),
    // fração do tamanho máximo da logo no replay (0 < scale <= 1, duas casas); padrão 1
    scale: z.number().positive('A escala deve ser maior que 0').max(1, 'A escala deve ser no máximo 1')
        .refine(twoDecimals, 'Use no máximo duas casas decimais').optional(),
    value: z.number().nonnegative().max(99999999.99).refine(twoDecimals, 'Use no máximo duas casas decimais'),
    courtIds: z.array(id).min(1, 'Selecione ao menos uma quadra').max(100).refine(
        ids => new Set(ids).size === ids.length,
        'Não repita quadras',
    ),
}).strict()
export const sponsorResponseSchema = z.object({
    id,
    name: z.string(),
    imageUrl: z.string().nullable(),
    duration: z.number(),
    scale: z.number(),
    value: z.number(),
    courtIds: z.array(id),
})
export const sponsorUpdateBodySchema = sponsorBodySchema.partial()
    .strict()
    .refine(v => Object.keys(v).length > 0, 'Informe ao menos um campo')

export const adminMetricsSchema = z.object({
    activeUsers: z.number().int(),
    totalCourts: z.number().int(),
    totalReplays: z.number().int(),
    mostAccessedCourts: z.array(z.object({
        courtId: id,
        name: z.string(),
        accesses: z.number().int(),
    })),
})
export const managerMetricsSchema = z.object({
    totalReplays: z.number().int(),
    totalSponsors: z.number().int(),
    peakHours: z.array(z.object({
        hour: z.string(),
        accesses: z.number().int(),
    })),
    courts: z.array(z.object({
        id,
        name: z.string(),
        replays: z.number().int(),
    })),
})
export const managerRequestsQuerySchema = z.object({
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
}).strict()

export const managerRequestListItemSchema = z.object({
    id: z.number().int(),
    user: z.object({ id, name: z.string(), email: z.string() }),
    cpf: z.string(),
    cnpj: z.string().nullable(),
    companyName: z.string(),
    courtQuantity: z.number().int(),
    address: z.object({
        street: z.string(),
        neighborhood: z.string(),
        zipCode: z.string(),
        city: z.string(),
        state: z.string(),
    }),
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED']),
    createdAt: z.iso.datetime(),
    reviewedAt: z.iso.datetime().nullable(),
    reviewedBy: id.nullable(),
})

// F7-03: gestores para o seletor de cliente do cadastro de arenas (GET /managers).
// O id é o gestor_arena.id_usuario, que o POST /arenas espera receber em clienteId.
export const managerItemSchema = z.object({ id, name: z.string(), email: z.string() })
export const managersQuerySchema = paginationQuerySchema.extend({
    q: z.string().trim().max(150).optional(),
}).strict()

export const forgotPasswordBodySchema = z.object({
    email: z.email(),
}).strict()

export const resetPasswordBodySchema = z.object({
    token: z.string().regex(
        /^[0-9a-f-]{36}\.\d{6}$/i,
        'Informe o token recebido por e-mail',
    ),
    password: z.string()
        .min(8)
        .max(72)
        .regex(/[A-Z]/, 'Deve conter letra maiúscula')
        .regex(/[a-z]/, 'Deve conter letra minúscula')
        .regex(/[0-9]/, 'Deve conter número')
        .regex(/[^A-Za-z0-9\s]/, 'Deve conter caractere especial'),
    passwordConfirmation: z.string(),
}).strict()
export const replayDetailSchema = z.object({
    id,
    court: z.object({
        id,
        name: z.string(),
    }),
    city: z.string(),
    recordedAt: z.iso.datetime(),
    duration: z.number(),
    videoUrl: z.string(),
    thumbnailUrl: z.string().nullable(),
    expiresAt: z.iso.datetime(),
    canDelete: z.boolean(),
})


export const managerRequestBodySchema = z.object({
    cpf: z.string().regex(/^\d{11}$/, 'O CPF deve conter 11 dígitos'),
    cnpj: z.string().regex(/^\d{14}$/, 'O CNPJ deve conter 14 dígitos').optional(),
    companyName: z.string().trim().min(2, 'Informe a razão social').max(150),
    courtQuantity: z.number().int().positive('A quantidade de quadras deve ser positiva').max(1000),
    address: z.object({
        street: z.string().trim().min(2).max(150),
        neighborhood: z.string().trim().min(2).max(100),
        zipCode: z.string().regex(/^\d{8}$/, 'O CEP deve conter 8 dígitos'),
        city: z.string().trim().min(2).max(100),
        state: z.string().regex(/^[A-Za-z]{2}$/, 'Informe a sigla do estado'),
    }).strict(),
}).strict()

export const managerRequestParamsSchema = z.object({
    id: z.coerce.number().int().positive(),
})

export const managerRequestStatusSchema = z.object({
    status: z.enum(['APPROVED', 'REJECTED']),
}).strict()

export const managerRequestResponseSchema = z.object({
    id: z.number().int(),
    userId: id,
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED']),
    message: z.string(),
})

// Composição do replay por câmera (issue #99). Proporções e artes são listas fechadas:
// cada uma precisa existir no agente (ffmpeg) e no front (prévia).
export const ASPECT_RATIOS = ['9:16', '4:5', '1:1', '4:3', '16:9'] as const
export const VIDEO_POSITIONS = ['center', 'high'] as const
export const BACKGROUNDS = ['ondas', 'quadra', 'padrao', 'liso'] as const
const decimals = (places: number) => (value: number) => Math.abs(value * 10 ** places - Math.round(value * 10 ** places)) < 0.000001

export const cameraCompositionBodySchema = z.object({
    aspectRatio: z.enum(ASPECT_RATIOS),
    crop: z.object({
        x: z.number().min(0).max(1).refine(decimals(3), 'Use no máximo três casas decimais'),
        y: z.number().min(0).max(1).refine(decimals(3), 'Use no máximo três casas decimais'),
        zoom: z.number().min(1).max(3).refine(decimals(2), 'Use no máximo duas casas decimais'),
    }).strict(),
    videoPosition: z.enum(VIDEO_POSITIONS),
    background: z.enum(BACKGROUNDS),
    // versão que o front carregou; null quando a câmera estava herdando. Obrigatório mesmo quando null.
    expectedVersion: z.number().int().min(1).nullable(),
}).strict()

export const cameraFrameBodySchema = z.object({
    // key devolvida por POST /uploads?context=frame; o objeto fica no bucket privado
    imageKey: z.string().regex(/^images\/frames\/[A-Za-z0-9_-]+\.webp$/, 'Informe a key devolvida por POST /uploads?context=frame'),
    width: z.number().int().min(1).max(32767),
    height: z.number().int().min(1).max(32767),
}).strict()

export const cameraCompositionSchema = z.object({
    cameraId: id,
    inherited: z.boolean(),
    aspectRatio: z.enum(ASPECT_RATIOS),
    crop: z.object({ x: z.number(), y: z.number(), zoom: z.number() }),
    videoPosition: z.enum(VIDEO_POSITIONS),
    background: z.enum(BACKGROUNDS),
    version: z.number().int().nullable(),
    updatedAt: z.iso.datetime().nullable(),
    updatedBy: z.object({ id, name: z.string() }).nullable(),
    applied: z.object({ version: z.number().int(), at: z.iso.datetime() }).nullable(),
    frame: z.object({
        url: z.string(),
        source: z.enum(['agent', 'manual']),
        width: z.number().int(),
        height: z.number().int(),
        capturedAt: z.iso.datetime(),
    }).nullable(),
    agentLastSeenAt: z.iso.datetime().nullable(),
})
