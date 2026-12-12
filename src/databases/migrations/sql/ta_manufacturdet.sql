USE wuerp_vnrd;

SET ANSI_NULLS ON;


GO
SET QUOTED_IDENTIFIER ON;


GO
CREATE TABLE [dbo].[ta_manufacturdet] (
	[keyid]						INT					NOT NULL,
	[isactive]					CHAR (1)				NOT NULL,
	[created]					DATETIME				NOT NULL,
	[user_code_created]		NVARCHAR (20)		NULL,
	[user_name_created]		NVARCHAR (50)		NULL,
	[updated]					DATETIME				NULL,
	[user_code_updated]		NVARCHAR (20)		NULL,
	[user_name_updated]		NVARCHAR (50)		NULL,
	[mo_no]						NVARCHAR (20)		NOT NULL,
	[mo_templink]				NVARCHAR (20)		NOT NULL,
	[mo_noseq]					NVARCHAR (20)		NOT NULL,
	[or_no]						NVARCHAR (20)		NULL,
	[mo_qty]						NUMERIC (16, 4)	NOT NULL,
	[mo_qty_record]			NUMERIC (16, 4)	NOT NULL,
	[mo_prerqty]				NUMERIC (16, 4)	NOT NULL,
	[mo_stockqty]				NUMERIC (16, 4)	NOT NULL,
	[mo_cancelqty]				NUMERIC (16, 4)	NOT NULL,
	[dept_code_forming]		NVARCHAR (20)		NULL,
	[forming_date]				DATE					NULL,
	[mo_instqty]				NUMERIC (16, 4)	NOT NULL,
	[mo_instdate]				DATE					NULL,
	[mo_otstqty]				NUMERIC (16, 4)	NOT NULL,
	[mo_otstdate]				DATE					NULL,
	[mo_instqty_temp]			NUMERIC (16, 4)	NULL,
	[mo_otstqty_temp]			NUMERIC (16, 4)	NULL,
	[mo_to_record]				NTEXT					NULL,
	[mo_from_record]			NTEXT					NULL,
	[mo_templink_related]	NVARCHAR (20)		NULL,
	[remark]						NTEXT					NULL,
	CONSTRAINT [PK_ta_manufacturdet] PRIMARY KEY CLUSTERED ([keyid] ASC) WITH (PAD_INDEX = ON, STATISTICS_NORECOMPUTE = OFF, IGNORE_DUP_KEY = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, FILLFACTOR = 80, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF) ON [PRIMARY]
) ON [PRIMARY] TEXTIMAGE_ON [PRIMARY];


GO
SET ANSI_PADDING ON;


GO
CREATE NONCLUSTERED INDEX [IX_ta_manufacturdet_MoNo]
	ON [dbo].[ta_manufacturdet]([mo_no] ASC, [isactive] ASC)
	INCLUDE([or_no]) WITH (PAD_INDEX = OFF, STATISTICS_NORECOMPUTE = OFF, SORT_IN_TEMPDB = OFF, DROP_EXISTING = OFF, ONLINE = OFF, ALLOW_ROW_LOCKS = ON, ALLOW_PAGE_LOCKS = ON, OPTIMIZE_FOR_SEQUENTIAL_KEY = OFF)
	ON [PRIMARY];


GO
ALTER TABLE [dbo].[ta_manufacturdet]
	ADD CONSTRAINT [DF_ta_manufacturdet_mo_otstqty_temp] DEFAULT ((0)) FOR [mo_otstqty_temp];