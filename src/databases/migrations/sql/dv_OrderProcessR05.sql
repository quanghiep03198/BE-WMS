USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[dv_OrderProcessR05] (
	[active]							NVARCHAR (5)	NULL,
	[updated]						DATETIME			NULL,
	[factory_deckers]				NVARCHAR (20)	NULL,
	[factory_erp]					NVARCHAR (20)	NULL,
	[brand]							NVARCHAR (20)	NULL,
	[buy_season]					NVARCHAR (20)	NULL,
	[buy_month]						NVARCHAR (20)	NULL,
	[PO]								NVARCHAR (255)	NULL,
	[shoestyle_codecust]			NVARCHAR (255)	NULL,
	[shoestyle_namecust]			NVARCHAR (255)	NULL,
	[color_sn]						NVARCHAR (50)	NULL,
	[po_totalqty]					INT				NULL,
	[erp_totalqty]					INT				NULL,
	[mo_no]							NVARCHAR (MAX)	NULL,
	[shipID]							NVARCHAR (50)	NULL,
	[erp_shipID]					NVARCHAR (50)	NULL,
	[XF_Date]						DATETIME			NULL,
	[erp_XF_Date]					DATETIME			NULL,
	[currentXF_Date]				DATETIME			NULL,
	[newXF_Date]					DATETIME			NULL,
	[actual_XF_Date]				DATETIME			NULL,
	[tech4]							DATE				NULL,
	[PONotes]						NVARCHAR (255)	NULL,
	[delay_code]					NVARCHAR (255)	NULL,
	[delay_reason]					NVARCHAR (MAX)	NULL,
	[si_receiving_date]			DATETIME			NULL,
	[remark]							NVARCHAR (255)	NULL,
	[remark_R05]					NVARCHAR (255)	NULL,
	[isdirect]						BIT				NULL,
	[region]							NVARCHAR (255)	NULL,
	[destCountry]					NVARCHAR (255)	NULL,
	[po_type]						NVARCHAR (50)	NULL,
	[ship_type]						NVARCHAR (50)	NULL,
	[distinctPOvalue]				NVARCHAR (255)	NOT NULL,
	[direct_SalesOrder]			NVARCHAR (255)	NULL,
	[direct_CustomerPO]			NVARCHAR (255)	NULL,
	[remark_apisend]				NVARCHAR (127)	NULL,
	[FactoryProjectType]			NVARCHAR (20)	NULL,
	[inspection_date]				DATE				NULL,
	[air_pay_by_factory]			NVARCHAR (255)	NULL,
	[air_pay_by_deckers]			NVARCHAR (255)	NULL,
	[shoestyle_codefactory]		NVARCHAR (255)	NULL,
	[keyid]							INT				IDENTITY (1, 1) NOT NULL,
	[RequestedXFDate]				DATETIME			NULL,
	[OriginalConfirmedXFDate]	DATETIME			NULL,
	CONSTRAINT [column_b_pk] PRIMARY KEY CLUSTERED ([keyid] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_distinctPO]
	ON [dbo].[dv_OrderProcessR05]([distinctPOvalue] ASC) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[dv_OrderProcessR05]
	ADD DEFAULT ('N') FOR [factory_deckers];


GO
EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'dv_OrderProcessR05', @level2type = N'COLUMN', @level2name = N'tech4';


GO
EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'FactoryProjectType', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'dv_OrderProcessR05', @level2type = N'COLUMN', @level2name = N'FactoryProjectType';


GO
EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'OTD-R', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'dv_OrderProcessR05', @level2type = N'COLUMN', @level2name = N'RequestedXFDate';


GO
EXECUTE sys.sp_addextendedproperty @name = N'MS_Description', @value = N'OTD-C', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'dv_OrderProcessR05', @level2type = N'COLUMN', @level2name = N'OriginalConfirmedXFDate';