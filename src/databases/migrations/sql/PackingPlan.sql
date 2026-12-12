USE DV_DATA_LAKE;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[PackingPlan] (
	[keyid]					INT					IDENTITY (1, 1) NOT NULL,
	[isactive]				CHAR (1)				NOT NULL,
	[created]				DATETIME				NOT NULL,
	[user_code_created]	NVARCHAR (20)		NULL,
	[user_name_created]	NVARCHAR (50)		NULL,
	[updated]				DATETIME				NULL,
	[user_code_updated]	NVARCHAR (20)		NULL,
	[user_name_updated]	NVARCHAR (50)		NULL,
	[PO]						NVARCHAR (50)		NULL,
	[Color_code]			NVARCHAR (30)		NULL,
	[Size]					NVARCHAR (255)		NULL,
	[Factory_code]			NVARCHAR (30)		NULL,
	[Item_qty]				NUMERIC (38, 5)	NULL,
	[Qty_per_pkg]			NUMERIC (38, 5)	NULL,
	[Pkg_count]				NUMERIC (38, 5)	NULL,
	[Weight]					NUMERIC (38, 5)	NULL,
	[Scan_id]				NVARCHAR (50)		NOT NULL,
	[Actual_weight_in]	FLOAT					NULL,
	[Actual_weight_out]	FLOAT					NULL,
	[remark]					NVARCHAR (255)		NULL,
	[SerialFrom]			NVARCHAR (100)		NULL,
	[SerialTo]				NVARCHAR (100)		NULL,
	[Series_number]		NVARCHAR (100)		NOT NULL,
	[Ref_number]			NVARCHAR (63)		NULL,
	[weighing_time]		DATETIME				NULL,
	PRIMARY KEY CLUSTERED ([keyid] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY];


GO
ALTER TABLE [dbo].[PackingPlan]
	ADD DEFAULT ('Y') FOR [isactive];


GO
ALTER TABLE [dbo].[PackingPlan]
	ADD DEFAULT (getdate()) FOR [created];

SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_PackingPlan_factory_po_size]
	ON [dbo].[PackingPlan]([Factory_code] ASC, [PO] ASC, [Size] ASC)
	INCLUDE([Series_number], [Weight], [Actual_weight_in], [Scan_id], [created]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_PackingPlan_po_size_factory]
	ON [dbo].[PackingPlan]([PO] ASC, [Size] ASC, [Factory_code] ASC)
	INCLUDE([Series_number], [Actual_weight_in]) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];